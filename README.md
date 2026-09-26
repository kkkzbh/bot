# QQ AI Chat Bot

一个基于 Koishi、OneBot、LLBot、PMHQ 和 ChatLuna 构建的 QQ 聊天机器人。

## 生产部署

生产环境运行在 `km6` 上，只维护一份 PMHQ、LLBot、Koishi 完整栈实例。部署说明维护在 [`deploy/README.md`](deploy/README.md)。

```text
/opt/qqbot/app       当前应用实例
/opt/qqbot/data      运行数据和缓存
/opt/qqbot/shared    env 文件和服务器维护配置
```

从本地 checkout 部署：

```bash
cd ~/code/qqbot
deploy/deploy.sh km6
```

## 运行边界

这个仓库只作为源码、构建和运行工作区使用。

生成产物和本地运行状态不进入 Git：

```text
build/
dist/
.runtime/tmp/
.runtime/
data/koishi.db
data/logs/
node_modules/
```

如果某个文件会被 build、test、dev 或 runtime 命令反复生成，并且可以安全重建，就应该放进 `.gitignore`，不要靠反复手动删除维护。

## 本地开发

ChatLuna 使用官方 npm 插件，版本固定在 `package.json` 与 `pnpm-lock.yaml` 中。开发和部署只需要 QQBot 仓库。

在 `~/code/qqbot` 中安装依赖并验证：

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build
```

`pnpm build` 先检查类型，再生成 Node.js 运行产物写入 `dist/`；不会编译或修改官方插件。`dist/` 已被忽略，不应提交。

只修改独立管理端前端时，需要同时运行 `pnpm admin:typecheck` 与 `pnpm admin:build`。涉及 runtime backend、shared runtime types、Admin API contract，或 `koishi.yml` 使用的 managed env key 时，需要运行 `pnpm build`。

## 运行命令

生产服务在 `km6` 上通过 systemd 管理，操作见 [部署说明](deploy/README.md)。本地 `knix` 用于编辑、构建和测试。

启动前检查运行产物，不会隐式构建；官方插件由锁文件固定并在安装依赖时取得。

## 环境文件

模板文件的职责边界：

```text
config/.env.example          developer-local 模板，复制为 .env.local
config/.env.server.example   server runtime 模板，复制为服务器上的 .env.server
```

密钥只放在本地 env 文件中。不要提交 `.env.local`、`.env.server`、`.runtime/` 或运行数据库。

关键运行配置：

```dotenv
ONEBOT_WS_ENDPOINT=ws://127.0.0.1:3001
KOISHI_HOST=127.0.0.1
KOISHI_PORT=5140
SQLITE_PATH=./data/koishi.db
LLBOT_RUNTIME_DIR=./.runtime/llbot
LLONEBOT_DATA_DIR=./.runtime/llonebot
```

新安装默认关闭语音输入和输出，通过 Console 的回复插件配置启用。生产语音输出由 km6 上的 GPT-SoVITS v2ProPlus CPU 服务提供，`QQ_VOICE_TTS_BASE_URL=http://127.0.0.1:5162`，密钥与服务器 TTS 配置一致。服务器保持语音输入关闭；模型部署、开机启动和健康检查见 [部署说明](deploy/README.md#cpu-voice-synthesis)。

## 管理控制台

管理入口由 `qqbot-control.service` 监听 5140 端口，根路径跳转到 `/koishi-console/`；Koishi 在 5141 端口提供 Console、机器人 HTTP 路由及 `/api/admin/v1`。QQBot 的首页、运维、模型和人设页面作为原生 Console 扩展加载。日志、沙盒和插件设置使用官方页面。

Agent 通过 Console 的 `/chatluna-agent` 页面管理 MCP、工具、技能、Computer 和定时任务，写入由官方 runtime service 负责。配置保存在 `data/chatluna/agents/config.json`；部署将 `data/chatluna` 链接到持久化目录。QQBot 的工具策略负责 QQ 会话的产品权限边界，见 [能力架构](docs/agent-capability-architecture.md)。

启动前必须显式配置浏览器实际使用的 Origin：

```dotenv
QQBOT_ADMIN_ORIGIN=https://实际管理端域名
QQBOT_ADMIN_SSH_ORIGIN=http://127.0.0.1:5140
```

`QQBOT_ADMIN_ORIGIN` 必须匹配 Tailnet 浏览器 Origin，`QQBOT_ADMIN_SSH_ORIGIN` 必须匹配 SSH 本地转发产生的浏览器 Origin。Admin API 会校验两个 Host；所有变更请求还会校验两个 Origin。生产环境中的 Koishi 只监听 loopback，管理台通过 Tailnet-only Tailscale Serve 入口发布。Console 复用同一组 Host、loopback 与 Tailscale 身份校验，只允许本机、SSH Tunnel 和受控 Tailnet 访问；Cloudflare 公共绑定域名无法访问 Console。Secret 字段只返回是否已配置。

## 运行辅助脚本

当前保留的是直接面向 workspace runtime 的脚本：

```text
scripts/run-koishi-with-env.sh
scripts/run-llbot-host.sh
scripts/verify-qqbot-host-runtime.sh
scripts/server-recover-qq-login.sh
scripts/run-voice-tts-local.sh
scripts/publish-voice-tts-tailnet.sh
```

这些脚本是当前 workspace 的直接 runtime helper。

## 测试策略

测试维护遵循 [`docs/testing-policy.md`](docs/testing-policy.md)。测试应聚焦稳定用户行为、运行时契约、产物形状和职责边界，避免继续为已经移除的部署路径保留大范围字符串快照。

## 群聊总结

功能命令使用 Koishi 原生指令：私聊直接发送，群聊需 @机器人；各功能可用的群聊由插件过滤器决定。发送 `功能` 查看小祥功能菜单，在群里 @机器人 发送 `群聊总结` 即可生成总结；也支持 `群聊总结状态` 和 `群聊总结上次`。

每群默认持久保存最近 10,000 条待总结消息。总结冻结本轮消息，按照模型窗口分批合并；QQ 确认发送后消费本轮消息，新消息保留到下一轮。失败保留消息，消息池达到上限时淘汰最旧记录。启用范围、消息池大小、模型窗口和关注方向在群聊总结插件中配置。详见 [群聊总结](docs/group-summary.md)。

## Codeforces

```text
cf
cf tourist
rating tourist
sub tourist
ct
```

发送 `cf` 查看图片菜单。比赛默认查询即将开始的赛程；也可发送 `ct 进行中` 或 `ct 已结束`。提交和比赛每次展示最近 5 条，比赛时间使用北京时间。

## 项目导航

- [`koishi.yml`](koishi.yml) 按接入与数据库、管理、策略、会话输入、校园业务、功能、对话引擎和工具能力分组。实例别名在整个配置树中唯一；回复输入、自然触发、ChatLuna 和工具扩展按此顺序装载。
- 插件的开关、白名单、语言、定时规则、路由路径和数值直接写在配置中，通过原生 Console 的插件配置页修改；省略时使用插件 Schema 默认值。环境变量用于密钥、服务地址、监听参数和部署存储位置。宿主进程的启动参数继续由部署环境管理。
- 语音输入、输出和语言由回复插件管理，语音桥接、自然触发状态和实时消息读取它的生效配置；实时消息总开关和回复中断开关位于功能策略插件。功能命令的可用群聊由各插件的过滤器管理。
- 服务器的配置由 Console 持久维护；本地模板的分组和命名调整不会覆盖已有服务器配置，部署规则见 [`deploy/README.md`](deploy/README.md)。
- [文档索引与维护边界](docs/README.md)
- [脚本用途](scripts/README.md)
