# 外循环 V1 实施计划

计划日期：2026-10-21。依据：[个人常驻智能体设计](always-on-outer-loop-2026-10-21.md)、[移除 Koishi 的迁移方案](koishi-removal-2026-10-21.md)。主语言为 TypeScript；需要时再引入 Rust、C++、Python 编写的独立服务。

## 目标

V1 交付一条最小但完整的外循环链路，分两个里程碑：

- **V1a 对话**：主人在网页上与智能体多轮对话，用来评估回答效果。
- **V1b 唤醒与恢复**：智能体自己安排唤醒、按时主动发消息；崩溃重启后不重发、不丢计划。

V1 与现有系统完全隔离：独立进程、独立数据库、自带模型客户端，不接 QQ，不改动 Koishi、ChatLuna、koishi.db 和 `src/model-config`。先在本机（knix）完成开发和验收；部署到 km6 是可选的最后一步，在需要真正常驻时进行。

代码按正式结构编写，后续阶段直接在上面扩展。

## 通过条件

### V1a

1. 在网页上发消息，能得到回复；多轮对话的上下文正确；笔记工具可以写入和检索。
2. 回复处理期间再发消息：会合并或打断当前运行，不会出现两份回复。
3. 活动页能查到每次运行的触发事件、模型步骤、工具调用、token 用量和错误。
4. 单次运行和每日的 token 上限生效，超出时给出明确提示。
5. `src/core` 不依赖 koishi、chatluna、langchain、`src/host`；`src/core` 和 `src/host` 都不依赖 `src/plugins`、`src/model-config`。这些由测试强制检查。
6. 对比测试：用同一批问题在 V1a 和现有 QQ 主对话上提问（模型相同），记录主人的人工评价。

### V1b

7. 让它“5 分钟后提醒我 X”，到点后它主动在网页上发出提醒；唤醒可以列出和取消。
8. 在运行中途和发送之后分别杀掉进程，重启后：已发出的消息不重发；未完成的运行按规则重跑或标记中断；到期的唤醒按宽限期补执行，超出宽限期的标记为错过，并在下一次运行时告知主人。
9. 唤醒频率限制生效：单次运行安排的唤醒数量有上限，最短间隔为 1 分钟。

## 范围

| 里程碑 | 内容 |
| --- | --- |
| V1a | 事件日志、运行日志、发送记录；调度（单活动运行、合并窗口、打断）；主智能体循环与工具注册；工具 `send`、`note_write`、`note_search`；预算；自带模型客户端；网页对话页与活动页 |
| V1b | 唤醒服务（安排、列出、取消、定时器、启动对账、错过策略、频率限制）；崩溃恢复判定；后台车道与用户优先；网页唤醒页 |

V1 不做：

- QQ 渠道（V2 通过 OneBot 中继接入）；
- 业务工具；
- 委派与工作者插件；
- 周期性计划任务；
- 记忆证据与后台整理；
- 规则四档与审查（V1 的工具都没有外部副作用）；
- 上下文压缩（V1 用固定窗口）；
- 与 `model-config` 统一的模型配置。

## 运行形态

本机：

```
浏览器 ──► http://127.0.0.1:5142/agent/ ──► qqbot-core
qqbot-core：data/core.db（node:sqlite，WAL）
           模型客户端 ──► magpie（http://127.0.0.1:3425/v1）
```

- qqbot-core 只监听 127.0.0.1。本机测试不经过 `qqbot-control`。
- 数据库使用 Node 内置的 `node:sqlite`，部署时无需构建原生模块。本机 Node 24.19 和 km6 Node 22.23 都已验证可用（Node 22 上会输出实验特性警告）。所有访问经过 `Store` 接口，以后可以换成 better-sqlite3。
- 部署到 km6 时：新增 `qqbot-core.service`；`qqbot-control` 增加 `/agent/` 和 `/api/agent/v1/*` 两个路由前缀，复用现有的认证；km6 上的 magpie 同样监听 127.0.0.1:3425。

## 模型

- 默认模型为 `workbuddy-ai/deepseek-v4.1-flash`，与生产 QQ 主对话相同，便于对比。本机 magpie 已确认提供该模型。
- 通过配置可以换成 magpie 上的其他模型，例如 `workbuddy-ai/gpt-6-astra`、`workbuddy-ai/grok-4.7`。
- 自带客户端位于 `src/host/model/`，调用 OpenAI 兼容的 Chat Completions 接口，支持 tools、tool 角色消息、工具调用 ID、用量统计和中止信号。
- 错误按项目要求保留具体原因：失败的操作、所处阶段、上游 HTTP 状态和提供方错误码，并在日志中脱敏。
- 客户端在 core 中的接口是 `ModelPort`，core 只依赖这个接口。以后接回 `model-config` 只需要换一个实现。
- V1 不读取 `.runtime/model-config.json` 和 KEK，也不使用 Codex 或 Copilot 的 OAuth。magpie 在本机无需认证；如果需要密钥，从 `.env.local` 读取。

## 代码结构

先放在现有仓库内，使用独立的 tsconfig 和构建入口，不影响 Koishi 的构建。拆分 workspace 留到移除 Koishi 时进行。

```
src/core/                     不依赖任何框架，只依赖 zod 和 Node 标准库
  events/      事件类型、来源与信任标签、去重键
  runs/        运行状态机、步骤记录、恢复判定（V1b）
  scheduler/   车道（user / background）、单活动运行、合并窗口、打断
  agent/       上下文组装、模型循环、预算、ModelPort 接口
  tools/       工具注册（zod → JSON Schema）、执行、结果记录
  wakeups/     唤醒服务（V1b）
  store/       Store 接口与表结构迁移
src/host/
  main.ts      组合根：读取配置、构造服务、启动和停止
  config.ts    环境变量与配置文件校验（zod）
  sqlite.ts    基于 node:sqlite 的 Store 实现
  model/       OpenAI 兼容客户端，实现 ModelPort
  http.ts      node:http 加小型路由；SSE 推送
  channels/web.ts   网页渠道：入站消息、出站推送、送达确认
  web/client/  Vue SPA，使用独立的 Vite 配置
tests/core、tests/host
```

脚本：

- `pnpm core:build`：编译 core 与 host 到 `.runtime/core/dist`，并构建网页；
- `pnpm core:start`：本机启动 core，读取 `.env.local`；数据库与人设默认位于 `.runtime/core/`；
- `pnpm core:web:typecheck`：检查网页类型；
- `pnpm core:test`：运行 core、host 与边界测试；
- `pnpm core:format`、`pnpm core:format:check`：用 Prettier 格式化或检查外循环代码（4 空格、行宽 100），范围由 `.prettierignore` 限定，仓库其余代码不受影响。

现有的 `pnpm build`、`pnpm test` 同时覆盖新增目录，保证整个仓库一起检查。

## 数据模型

| 表 | 关键字段 | 里程碑 |
| --- | --- | --- |
| `core_event` | id、ts、source（owner / wakeup / system）、channel、kind、payload（JSON）、dedupe_key（唯一） | V1a |
| `core_run` | id、trigger_event_id、lane、status（queued / running / completed / interrupted / failed）、reason、started_at、ended_at、error | V1a |
| `core_run_step` | run_id、seq、kind（model / tool）、摘要、tokens、耗时、error | V1a |
| `core_outbound` | id、run_id、channel、content、status（intent / delivered / unknown）、delivered_at | V1a |
| `core_note` | id、scope、text、source_event_id、created_at、updated_at | V1a |
| `core_usage_daily` | date、tokens_in、tokens_out | V1a |
| `core_wakeup` | id、due_at、reason、payload、created_by_run、status（pending / fired / missed / cancelled） | V1b |

时间统一用毫秒整数，JSON 字段存 TEXT，与 minato 的编码一致，便于以后合并。事件与发送记录共用一个递增序号，对话按到达顺序排列，不受同一毫秒的影响。表结构变更使用带版本号的迁移脚本（`PRAGMA user_version`）。

**存储与显示**（2026-10-22 修订，依据见 [运行中途收到新消息的处理](mid-turn-input-2026-10-22.md)的“存储方式的参考”）：

- 写入进入一个批次事务，同一连接立即可读，界面立即收到推送；批次最迟 50 ms 提交，`synchronous = NORMAL`。
- 强制提交的时刻：发出消息交给渠道之前、受理主人消息返回之前、服务停止时。
- 一次操作失败只撤销它自己的保存点，同一批次里的其他写入照常提交。
- 进程崩溃最多丢失最后一批未提交的写入；整机断电可能丢最后几批。
- 启动时把仍为 running 的运行记为中断（原因“服务重启”），在对话里说明，然后处理未读消息。重启后的页面直接读库显示。
- 以后加流式输出：生成中的片段只推送不写库，整条完成后写一条记录。

## 运行规则

### V1a

- **单活动运行**：同一时间只运行一个。
- **中途插话**（2026-10-22 修订，规则同 Claude Code，依据见 [运行中途收到新消息的处理](mid-turn-input-2026-10-22.md)）：
  - 空闲时收到主人消息立即开始运行，没有合并窗口；同一时刻到达的几条进入同一次运行。
  - 运行中收到的消息记为未读，不打断正在进行的模型调用和工具。当前这批工具执行完后，作为 user 消息插进同一次运行，并记录一个插话步骤。
  - 模型这一步没有调用工具就结束本次运行，未读消息开始下一次运行；`send` 带 `end_turn` 时如果有未读消息，本次运行继续。
  - 主人可以停止当前运行：取消正在进行的模型调用，已完成的步骤和已发出的消息保留，对话里留下停止记录，之后的运行会在上下文里看到“上一轮被中断”。
  - 交给模型的历史按消息被读取的先后排列，对话页按到达先后显示。
  - 原先的 400 ms 合并窗口和“未发言时取代重跑”已取消。
- **一次运行的流程**：
  1. 组装上下文；
  2. 调用模型；
  3. 执行工具；
  4. 循环，直到出现以下任一情况：`send` 带 `end_turn`、模型不再调用工具、达到步数上限（默认 8）、达到 token 上限。
- **发送**：只能通过 `send` 工具对外发言。模型最后输出的普通文本不会自动发出，而是作为未发送的内部文本记录下来。
- **送达**：先写意图记录，网页客户端收到后回传确认，再标记为已送达。SSE 断线重连后，页面重新加载对话，并按消息编号去重。
- **预算**：单次运行和每天都有 token 上限，超出后停止，并以系统消息告知。

### V1b

- **后台车道**：唤醒触发的运行进入后台车道。用户消息到达时，后台运行在下一个步骤边界中止，并重新排队。
- **恢复**：启动时把状态为 running 的运行标记为 interrupted。
  - 没有任何发送记录的：用同一触发事件重新排队；
  - 已有发送记录的：不重跑，只追加一条系统事件，说明“上次运行被中断”。
- **唤醒**：只为最近到期的唤醒设置一个定时器。启动时对账：
  - 逾期在宽限期（默认 10 分钟）内的，立即执行；
  - 超出宽限期的，标记为 missed，并生成系统事件，交给下一次运行告知主人。
- **频率限制**：单次运行最多安排 5 个唤醒，最短间隔 1 分钟。

## 主智能体

- **系统提示词分段且顺序固定**：身份、主人、当前时间与时区、渠道说明、工具规则、笔记摘要、待执行的唤醒（V1b）。每段计算哈希，内容不变时原文不变，以利于缓存。
- **人设与主人信息**：放在数据目录下的 `profile.yaml`（本机为 `.runtime/core/profile.yaml`，格式见 `config/core-profile.example.yaml`），本机测试可以先用祥子的人设文本。
- **历史**：从事件日志中取最近的消息，作为固定 token 窗口。
- **工具**：

| 工具 | 作用 | 里程碑 |
| --- | --- | --- |
| `send` | 向当前渠道发送消息，可以带 `end_turn` | V1a |
| `note_write`、`note_search` | 写入和检索笔记 | V1a |
| `schedule_wakeup` | 在指定时间或若干分钟后唤醒自己，附带原因 | V1b |
| `list_wakeups`、`cancel_wakeup` | 管理已安排的唤醒 | V1b |

## 网页

- **API**：

| 接口 | 作用 | 里程碑 |
| --- | --- | --- |
| `POST /api/agent/v1/messages` | 发送消息 | V1a |
| `GET /api/agent/v1/stream` | SSE 推送 | V1a |
| `POST /api/agent/v1/outbound/:id/ack` | 确认送达 | V1a |
| `GET /api/agent/v1/runs`、`GET /api/agent/v1/runs/:id` | 运行记录 | V1a |
| `GET /api/agent/v1/wakeups`、`DELETE /api/agent/v1/wakeups/:id` | 唤醒管理 | V1b |

- **页面**：对话页和活动页（V1a）；唤醒页（V1b）。
- 界面只展示必要信息，不显示内部键名。按项目要求，在本机用真实浏览器交互验证。

## 实施步骤

### V1a

| 步骤 | 内容 | 检查 |
| --- | --- | --- |
| 1 | `src/core` 的类型契约、Store 接口与表结构迁移、架构测试 | 单元测试；import 检查 |
| 2 | 调度器与运行状态机：单活动运行、合并、打断 | 假时钟、假模型的确定性测试，覆盖通过条件 2 |
| 3 | 主智能体循环：上下文组装、工具注册与执行、`send` 与笔记工具、预算 | 脚本化假模型测试多步工具调用 |
| 4 | host：组合根、配置、node:sqlite 实现、模型客户端、HTTP 与 SSE、网页渠道 | 集成测试：经 HTTP 完成一轮对话；模型客户端用假 HTTP 服务测试错误分类 |
| 5 | 网页对话页与活动页 | 类型检查与构建；本机真实浏览器验证 |
| 6 | 本机冒烟测试与对比测试：连接 magpie 和真实模型 | 通过条件 1–6 |

### V1b

| 步骤 | 内容 | 检查 |
| --- | --- | --- |
| 7 | 唤醒服务、后台车道、频率限制、唤醒工具 | 假时钟测试 |
| 8 | 崩溃恢复：运行中断判定、发送记录对账、唤醒对账 | 在各个阶段注入进程终止的测试；本机真实杀进程验证 |
| 9 | 唤醒页 | 本机真实浏览器验证 |
| 10 | 本机验收 | 通过条件 7–9 |

### 可选：部署到 km6

| 步骤 | 内容 |
| --- | --- |
| 11 | `render-systemd.mjs` 生成 `qqbot-core.service`，归入 `qqbot.target`，保留现有 Tunnel 的令牌文件配置 |
| 12 | `qqbot-control` 增加路由前缀；部署事务快照包含 `core.db`；`verify.sh` 增加健康检查；更新部署说明 |
| 13 | km6 部署，验证通过条件 1–9，并回归现有 QQ 功能 |

## 功能影响

### V1（本机开发与测试）

- **现有功能：没有任何改动，也没有任何失效。** V1 不修改 Koishi、ChatLuna、koishi.db、`src/model-config`、`src/plugins`，也不改部署脚本。生产环境不变。
- **新增**：网页对话、笔记、活动页（V1a）；自我安排唤醒与唤醒页（V1b）。
- **资源**：本机多一个 Node 进程；对话会产生 magpie 上的模型用量。
- **隔离**：网页上的智能体看不到 QQ 上的 ChatLuna 历史、记忆和命令结果；QQ 上的祥子也看不到网页对话。这种隔离持续到 V2。

### 可选的 km6 部署

- 现有功能不受影响。
- 部署会改动 `render-systemd.mjs`、`qqbot-control` 路由和部署脚本，需要回归部署与恢复流程。
- km6 上多一个常驻进程，约占 100–200 MB 内存；唤醒会产生持续的模型用量，受每日上限约束。

### 后续阶段的影响

| 阶段 | 立即失效或降级 | 恢复时间 |
| --- | --- | --- |
| V2：主人的 QQ 私聊接入 core（OneBot 中继） | 只有主人的私聊改由新智能体处理，其他用户和群聊不变。主人私聊里暂时没有：语音输入输出、表情包、多段回复、图片与文件读取、联网搜索、发送文件、ChatLuna 记忆、定时提醒对话。业务命令（教务、超星等只在私聊可用的命令）**必须继续交给 Koishi**：core 先通过 Koishi 提供的命令匹配接口判断，命中命令就交还 Koishi。这个接口没做好之前不能切换 | 随各能力迁入 core 逐项恢复 |
| V3：业务模块逐个迁移 | 已迁出模块的命令结果不再写入 Koishi 侧的对话历史，群聊里的祥子引用不到这些结果。迁移时需要短暂停止 Koishi 来复制数据表，期间 QQ 全部功能不可用，时长以分钟计。依赖 ChatLuna 的教务选课指导要等对话核心迁移后再迁 | 群聊对话迁入 core 后恢复 |
| V4：管理端独立 | Koishi 原生配置、状态、日志、沙盒页面下线，配置改由管理端各模块的设置页面编辑；ChatLuna Agent Console 下线 | 配置页随各模块迁移补齐；日志改用现有日志 API |
| V5：群聊与停掉 Koishi | 群聊自然回复、实时群聊窗口、回复打断、防撤回、群聊总结需要先在 core 中重做。如果选择先停掉 Koishi，这些功能会暂停 | 群聊扩展完成后恢复 |

### 永久不再迁移的功能

- **ChatLuna 的历史数据**：生产上有 86 个会话记录，不导入新的事件日志，只归档。新智能体不会延续 QQ 上祥子过去的对话；需要保留的事实应由主人确认后写入笔记，或从记忆插件迁移。
- **ChatLuna Agent Console**：包括 MCP、技能、Computer（Open Terminal）、子代理、定时任务的管理界面。对应能力以后由工作者插件和 core 的计划任务重新提供。
- **ChatLuna 的上下文压缩、多模态 `read_files`、`chatluna-storage` 文件链接**：历史消息中的旧附件链接会失效。
- **ChatLuna 定时任务**：生产上只有 1 个已经执行过的一次性提醒，没有待执行的任务。以后通过对话创建提醒，改用 core 的唤醒。
- **Koishi 原生控制台与插件生态**：配置热编辑页面、沙盒、插件市场。
- **遗留数据表**：`chathub_*`、`affinity_*`、`pokemon.*`、`analytics.*`、`automation_*` 归档，不迁移。

## 风险与待定事项

- `node:sqlite` 在 Node 22 上仍是实验特性，API 可能变化。用 `Store` 接口隔离，必要时换成 better-sqlite3。本机 Node 24 与 km6 Node 22 版本不同，测试要覆盖 Node 22。
- `workbuddy-ai/deepseek-v4.1-flash` 能否稳定完成多步工具调用和自我唤醒，要在步骤 6 用真实模型验证；不稳定时，对比 magpie 上的其他模型。
- WorkBuddy 登录过期会导致模型请求失败。客户端要报告具体的上游状态，网页上要显示可以理解的失败原因。
- 自带客户端与 `model-config` 暂时是两套模型接入，在 V2 之前合并。
- V2 之前要确定主人身份配置，以及 Koishi 命令匹配接口的实现方式。
- V5 之前要决定群聊是继续由 Koishi 处理，还是先暂停。

## 实施记录

V1a 已在本机实现并验收，记录见 [外循环 V1a 本机验收](../validation/outer-loop-v1a-2026-10-21.md)。2026-10-22 按主流做法改为中途插话加主动停止，见上文“中途插话”。
