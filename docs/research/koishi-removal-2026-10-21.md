# 移除 Koishi 的迁移方案

调研日期：2026-10-21。目标：P0 第一步，让 QQBot 运行时不再依赖 Koishi，为[个人常驻智能体](always-on-outer-loop-2026-10-21.md)提供自有宿主。本文基于仓库静态统计和 km6 的只读检查，尚未实现。

## 结论

移除 Koishi 是一次大范围但以机械改动为主的重构。真正的难点只有两处：

1. **ChatLuna 是 Koishi 插件。** 移除 Koishi 就意味着同时移除 ChatLuna，主对话必须换成自有的最小模型循环。这一步正好就是常驻智能体的主智能体循环，不算额外工作。
2. **数据库是单写者。** Koishi 用 sql.js（WASM）驱动读写 122 张表（生产库 28 MB，`journal_mode=delete`）。两个进程不能同时写同一个文件，表的归属只能按模块整体迁移。

推荐采用逐步替换：先上线一个新宿主进程 `qqbot-core`，由它持有 OneBot 连接，再通过本地 OneBot 中继把它不处理的事件转给 Koishi。之后按模块搬迁：每搬一个，它的表、HTTP 路径和命令就归新宿主。最后搬对话核心，并停掉 Koishi。每一步都可以单独部署和回退，生产行为逐步切换。

## 依赖现状

源码 328 个 TS 文件（不含管理端前端和测试），其中 138 个 import koishi。测试 234 个文件，其中 37 个依赖 Koishi Context 或内存数据库。

| Koishi 能力 | 使用规模 | 说明 |
| --- | --- | --- |
| `Context` 生命周期与服务 | `Context` 74 个文件；`ctx.on('ready'/'dispose')` 28 处；`provide/inject/get/set` 27 处；`ctx.parallel/emit/serial` 15 处；`types/` 中 16 个文件扩展 `Context` 声明 | 插件装配、跨插件服务和自定义事件 `qqbot/*` |
| 数据库（minato） | `ctx.model`/`ctx.database` 约 330 处调用；查询操作符只用到 `$in $nin $lt $lte $gt $gte $ne $or $exists $.count` | 生产库 122 张表，包含 ChatLuna 的 `chatluna_*` 和遗留的 `chathub_*`、`affinity_*`、`pokemon.*` 等 |
| `Session` | 47 个文件 | 常用字段：`userId platform channelId isDirect bot guildId messageId content state stripped author elements selfId quote send` |
| 消息元素 `h` | 约 30 个文件 | `shared/outbound/segments.ts`（804 行）负责把 `h` 转成发送段 |
| 中间件 | 7 处 | reply（3 处）、memory、group-natural、anti-recall、group-summary |
| 命令 | 全部经过 `shared/feature-commands.ts`，12 个模块使用 | 依赖 Koishi 的 `Command`、`Argv` 和 koishi.yml 中的 `$filter`（只在私聊可用） |
| HTTP（koa router） | 29 处 `ctx.server` | 绑定页、动作页、管理 API `/api/admin/v1/*`、自动化入口；对外请求经 `qqbot-control` 转发到 5141 |
| OneBot 直接调用 | `sendMessage` 6、`sendPrivateMessage` 1、`getGroupMemberList` 2、`getRecord` 1、`_request` 2；事件只多用了 `message-deleted` | 用量很小 |
| `Logger` | 39 个文件 | |
| `Schema` | 46 个文件 | 同时驱动 Koishi Console 的配置编辑和热重载 |
| `ctx.puppeteer` | 约 35 个文件 | 卡片渲染 |
| Console | management-console 通过 `ctx.console.addEntry` 挂载；前端只用到 `@koishijs/client` 的 `icons`、`useConfig`、`useColorMode`、`useContext` | 原生配置编辑、日志、状态、沙盒页也来自 Koishi |
| 构建与部署 | 插件以 `link:dist/plugins/*` 打包；`@koishijs/loader` 补丁；`run-koishi-with-env.sh`、`verify-runtime-artifacts.mjs`、`smoke-koishi-start.sh`；`qqbot-koishi.service` | |

不依赖 Koishi 的部分：`ctx.http` 未使用（统一用 fetch 和 undici）；`@napi-rs/canvas`、`cron-parser`、`zod`、`yaml` 已直接依赖；`src/control` 已经是独立进程。

LLBot 的 OneBot 配置（`config_2219854433.json`）使用 `connect` 数组，支持多条连接。当前只启用了正向 WS（端口 3001，带令牌），监听在 `0.0.0.0`。

## 目标结构

```
LLBot ──WS──► qqbot-core（新宿主）
                 ├─ OneBot 客户端：事件解析、动作调用、重连
                 ├─ 事件日志：所有收发消息
                 ├─ 入口管线：撤回记录 → 记忆记录 → 群总结记录 → 命令 → 对话
                 ├─ 已迁移模块：命令、定时任务、HTTP 路由、数据表
                 ├─ HTTP 服务（5142）
                 └─ OneBot 中继（127.0.0.1:3101）──► Koishi（未迁移部分，逐步缩小）
qqbot-control（5140）：按路径转发到 core 或 Koishi
```

## 替换对照

| Koishi 能力 | 替换 |
| --- | --- |
| 插件、Context、`provide/inject` | 组合根 `src/host/main.ts` 显式构造服务。模块接口为 `setup(services, config, signal) → dispose`；服务类型集中定义，不再扩展全局 `Context` |
| `ctx.on('ready'/'dispose')`、计时器 | 模块生命周期，配合 `AbortSignal`；调度服务统一管理定时器并负责释放 |
| `ctx.parallel/emit` 和 `qqbot/*` 事件 | 有类型的事件总线 |
| `Logger` | 自有 logger，保留 Koishi 的 `logger.info('%s', …)` 格式化用法以减少改动；保留现有的日志脱敏 |
| `Schema` 与 koishi.yml | zod 校验；`config/qqbot.yaml` 沿用 `${{ env.X }}` 插值；配置变更时重启对应模块（先 dispose，再 setup） |
| adapter-onebot、`Session`、`bot.internal` | 自有 OneBot v11 客户端，使用数组消息格式。`InboundMessage` 覆盖上表列出的常用字段；`reply()` 和 `BotApi` 替代 `session.send` 与 `bot.internal` |
| `h` 元素 | 自有 `Segment` 类型，直接对应 OneBot 段，并提供 `seg.text/at/quote/image/record/file` 等构造函数 |
| 中间件 | 顺序明确的入口管线，每一段可以消费消息或放行 |
| `Command`、`Argv`、`$filter` | 在 `FeatureCommands` 内部实现参数解析（`<必填>`、`[可选]`、别名、@ 或称呼寻址），可用范围由模块的 `availableIn` 决定 |
| koa router | 自有 HTTP 服务（node:http 加小型路由，或 Hono）；`qqbot-control` 按路径前缀转发 |
| minato / sql.js | better-sqlite3（WAL）加一个过渡兼容层，只实现已经用到的接口：`get/set/create/upsert/remove/select().execute(count)/withTransaction`、上面列出的操作符、`limit/offset/sort/fields`。表结构由 `model.extend` 改写为显式的 SQL 迁移，表名和列编码保持一致，数据可以原样复制 |
| `ctx.puppeteer` | 基于 puppeteer-core 的渲染服务，接口与现有调用一致 |
| Console 与管理扩展 | 管理端改为独立 SPA，由 core 提供，`qqbot-control` 继续负责认证；用自有 composable 替换 `@koishijs/client`。原生配置页改为管理端里各模块的设置；日志已有 `/api/admin/v1/logs`；沙盒由网页对话渠道替代 |
| ChatLuna 与 LangChain | 主智能体最小循环：经 `model-config` 现有的提供方调用模型，用 zod 定义工具并转成 JSON Schema，历史取自事件日志。ChatLuna Agent Console（MCP、技能、Computer、子代理、定时任务）不迁移，后续由工作者插件承担 |
| Koishi 测试上下文 | 测试夹具：内存 better-sqlite3、假 OneBot 服务、HTTP 测试客户端 |
| 构建与部署 | 单次 tsc 构建，运行 `node dist/host/main.js`，服务单元为 `qqbot-core.service`；删除 `link:` 依赖、loader 补丁和 Koishi 专用脚本 |

## 迁移步骤

### M0 新宿主与中继（不改变行为）

- 实现组合根、logger、配置、HTTP、数据库层、OneBot 客户端和 OneBot 中继。
- 中继：core 作为客户端连接 LLBot，并在 127.0.0.1:3101 提供 OneBot v11 WS 服务端。未被消费的事件原样转给下游；下游的动作透传给 LLBot，并重新映射 `echo`；生命周期和心跳事件同样转发。
- 部署：新增 `qqbot-core.service`；Koishi 的 `ONEBOT_WS_ENDPOINT` 改为指向中继；`qqbot-control` 的路由表增加 core 一项。
- 通过条件：Koishi 的全部功能回归无变化；中继引入的延迟可以忽略；LLBot 重启、core 重启、Koishi 重启各自都能自动恢复；回滚只需把端点改回 3001。

### M1 事件日志与网页对话渠道

- core 记录所有收到和发出的消息，这是常驻智能体的事实来源。
- 管理端增加网页对话渠道，供主人使用，也用于本地测试（本地不启动 QQ 完整栈）。

### M2 业务模块逐个迁移

顺序：oj-tools → zyh → hbu-second-class → nte → genshin → chaoxing → campus-auth-core。hbu-jw 放到 M4 之后，因为它的选课指导通过 `commandHandoff` 交给对话链路执行。

每个模块的迁移动作：

1. 改写模块：`Session` 换成 `InboundMessage`，`h` 换成 `Segment`，`Schema` 换成 zod，`ctx` 换成服务对象。
2. 部署事务中停止 Koishi，用 `ATTACH` 加 `INSERT … SELECT` 把该模块的表复制到 `data/qqbot-core.db`，核对行数后再启动。
3. 把该模块的 HTTP 路径切到 core，并从 koishi.yml 中删除该模块。
4. 中继不再转发该模块命令。

功能命令的结果目前会通过 `nativeFeatureChat` 写入 ChatLuna 历史，供后续对话引用。迁出之后，这部分上下文改由 core 的事件日志保存；在 M4 之前，Koishi 侧的对话看不到这些命令结果。

### M3 管理端

admin-api 迁入 core；管理端改为独立 SPA。模型配置、人设、记忆、状态页面保留；Koishi 原生配置页的功能拆进各模块的设置。

### M4 对话核心

- 主智能体最小循环接管私聊对话；记忆、附件、联网、表情包改为工具；保留投递检查点与回执。
- 群聊对话有两种选择：继续由下游 Koishi 加 ChatLuna 处理，直到群聊扩展重写；或者暂停群聊自然回复。需要主人决定。
- hbu-jw 随后迁移。

### M5 停掉 Koishi

- 群聊路径完成迁移或停用后，停止 Koishi，删除中继下游、`koishi`、`@koishijs/*`、`koishi-plugin-*`、ChatLuna 和 LangChain 依赖，以及 loader 补丁和 Koishi 脚本。
- `koishi.db` 归档保存；ChatLuna 和遗留表不再迁移。

## 数据库细节

- minato 的列编码：`date/time/timestamp/boolean/integer` 为 INTEGER，`json/list/string/text` 为 TEXT，`binary` 为 BLOB。迁移前需要用生产库副本逐表核对日期的单位和 `list` 的分隔格式，这一步写成测试。
- sql.js 驱动把整个库读入内存，写回时覆盖文件。迁移时必须先停止 Koishi，再复制表；绝不能让两个进程同时写同一个文件。
- 生产中 Koishi 内置的 `user`、`channel`、`binding` 表没有被我们的代码使用，不迁移。
- better-sqlite3 是原生模块，需要确认构建产物与 km6 的 Node 22.23 匹配。如果不想引入原生依赖，可以改用 Node 22 的 `node:sqlite`，但它在 Node 22 中仍是实验性 API。

## 风险

- 中继必须忠实转发 OneBot 动作和响应，文件上传、语音和合并转发等长耗时动作要单独测试。
- 兼容层容易长期留存。规定新代码一律使用类型化的仓储接口，兼容层只服务尚未改写的调用点。
- M2 期间，命令结果不再进入 Koishi 侧的对话历史，群聊里引用命令结果的体验会暂时变差。
- 配置热重载改为重启单个模块，需要确认每个模块的 dispose 能完整释放资源（定时器、WebSocket、浏览器页面）。
- LLBot 的 WS 端口监听在 `0.0.0.0`。是否改为只监听本机，需要单独决定，并核对 km6 的防火墙。

## 验证

- 每个步骤：`pnpm typecheck`、`pnpm test`、构建产物启动检查；在 km6 按[部署说明](../../scripts/deploy/README.md)验收。
- 中继：用假 LLBot 和假下游测试事件转发、`echo` 映射、断线重连和背压。
- 数据：用生产库副本测试表复制和读取，确认编码一致。
- 测试按[测试政策](../development/testing-policy.md)补充或改写；依赖 Koishi Context 的 37 个测试文件随模块迁移改用新夹具。
