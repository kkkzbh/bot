# 个人常驻智能体设计

调研日期：2026-10-21。目标：把本项目改造为以个人使用为主的常驻智能体。外循环（身份、唤醒、调度、记忆、权限、渠道）由我们自己实现；需要动手的工作交给本机已安装的 Codex、Claude Code、OpenCode 等 harness。群聊机器人降为后续扩展。Koishi 与 ChatLuna 退出核心。

产品参照见 [Grok Bot 与 Dots 调研](always-on-agent-products-2026-10-21.md)。本文包含本机实测，均为单次样本，只用于判断量级。设计尚未实现，生产环境未做任何变更。

## 结论

结构采用“主智能体 + 委派工作者”，与 Grok Bot、Dots 公开的做法一致：

- **主智能体**：自有的模型循环。持有身份、笔记与记忆、目标和计划，负责回应主人、安排唤醒、做轻量工作，并决定是否委派。
- **工作者**：harness 原样运行，使用开发者个人配置（skills、MCP、AGENTS.md、hooks、登录），不加人设。它只拿到主智能体写的任务说明，结果作为事件回到主智能体。
- **两台电脑**：km6 作为常驻电脑，相当于 Dots 的云端电脑；knix 作为已连接的个人电脑，在线时可用。工具调用和委派都显式指定目标机器。

主智能体不是转发器。Grok Bot 本身就带工具和电脑，Dots 自己处理协调和轻量工作。只有需要编码、长时间运行或特定工作区的任务才交给工作者。

## 运行模型

### 唤醒来源与队列

| 来源 | 示例 | 队列 | 默认权限 |
| --- | --- | --- | --- |
| 主人消息 | QQ 私聊、网页控制台、语音 | 用户 | 按规则执行 |
| 计划任务 | 每天 8 点汇总课表与待办 | 后台 | 只读；有副作用的动作需要规则允许 |
| 自我安排 | “两小时后检查构建结果” | 后台 | 同计划任务 |
| 外部事件 | 教务成绩更新、超星签到、邮件、GitHub | 后台 | 只读，需要主人事先要求关注 |
| 工作者回报 | 任务完成、失败、需要审批 | 智能体 | 结果视为数据，不视为指令 |
| 主动研究 | 空闲时整理与目标相关的信息 | 后台 | 严格只读，不能发消息 |
| 其他智能体或群聊 | 后续扩展 | 智能体 | 只作上下文，只有主人能指挥 |

调度规则：每个智能体同一时间只有一个活动运行；用户队列优先；后台运行可以被主人的新消息打断；同来源的事件合并，并设置频率上限。所有唤醒都写入运行日志，可以回答“它为什么在这个时候醒来”。

### 一次运行

1. 组装上下文：系统提示词分段、顺序固定，各段计算哈希，在压缩周期内固定不变（身份、主人信息、时区、渠道、电脑与工作者目录、技能、规则、笔记摘要、活动目标与任务）；本轮输入另外附上来源、渠道、附件和提醒。
2. 模型循环：调用工具，每步写检查点。
3. 发言用 `send` 工具，可以附带 `end_turn`。发送、步骤、运行三种状态分开记录；发送前记意图，收到回执后确认，无法确认的不自动重发。
4. 结束：更新目标进度，记录证据，供笔记整理使用。

### 委派

`delegate_task` 的参数：目标机器、harness、工作目录、任务说明（目标、约束、验收方式、必要的上下文摘录）、预算。工具立即返回任务编号。

工作者的事件（进度、审批、完成、失败）经任务管理器变成主智能体的唤醒。主智能体可以对任务追加要求、暂停或停止。工作者的输出不直接发给主人，由主智能体检查后汇报。

### 记忆

- **笔记**：偏好、决定、进行中的工作，独立于聊天记录，按主人、项目、智能体三种范围分片。写入时附带证据（来自哪条消息或哪个工具结果）。
- **后台整理**：先提出带证据的变更，再由另一次模型调用审查，最后由代码校验并在快照上应用。
- 现有的 `memory` 插件（抽取、向量检索、整理）作为基础继续使用。

### 目标与计划

- 目标的状态：进行中、暂停、受阻、额度用尽、预算用尽、完成。每个目标带 token 预算和时间预算，数据模型参照 Codex 的 `thread/goal`。
- 计划任务的字段：时区、频率、结束日期、通知规则、输出目的地。

### 权限

- **规则四档**：直接执行、被告知后执行、先问、交给主人。规则可以按工具、目标机器、外部账户来设定。
- **审查**：可能影响账户、对外发送或共享信息的动作，执行前单独做一次审查调用，结果为放行、需审批或移交。
- **硬性移交**：改密码、付款、删除数据，始终交给主人。
- **只读模式**：后台和主动研究只能用只读工具。
- **凭据**：网站登录通过私有表单填写，不经过模型；现有校园凭据的 KEK 加密存储继续沿用。

### 活动视图

管理端显示：进行中、计划中、已完成的工作；任务产出；待审批请求；唤醒日志与费用。“暂停”作用于主目标，“停止”可以针对单个委派任务。

## 工作者实测

环境：knix，Codex CLI 0.157.1、Claude Code 2.1.296、OpenCode 2.0.29、DeepSeek Harness（dsh）0.2.1-rc.2。km6：Codex 0.160.0、Claude Code 2.1.289（安装在 root 下），12 核、14 GiB 内存，其中约 7 GiB 已用。请求内容均为“只回复：在”。

| Harness | 配置 | 模型 | 输入前缀 tokens | 耗时 | 进程内存 |
| --- | --- | --- | --- | --- | --- |
| Claude Code `-p` | 开发者默认配置 | claude-opus-5-5 | 32,628 | 首字 2.5 s，整体 5.0 s | 275 MB |
| Codex app-server | 开发者默认配置 | gpt-6.1-sol | 失败：ChatGPT 账号（free plan）不支持该模型 | — | — |
| Codex app-server | 独立配置，仅 magpie 提供方 | deepseek-v4.1-flash-free | 11,855 | 3.2 s | 未测 |
| OpenCode `run` | 后台服务 | opencode/deepseek-v4.1-flash-free | 未测 | 4.9 s | 未测 |

含义：

- harness 每启动一轮就有 1 万到 3 万 tokens 的前缀和秒级启动开销。它适合做委派工作者，主智能体的循环不应建立在 harness 上。
- 开发者配置会加载个人的 hooks 和用户级 MCP，这正是工作者需要的能力。但当前配置选用的模型在 knix 上不可用，km6 也还没有服务用户可用的 harness 配置，需要在 P0 解决。

## 工作者协议对比

| 能力 | Codex app-server | Claude Code（Agent SDK / stream-json） | ACP（OpenCode、Hermes、Gemini、claude-agent-acp、codex-acp 等） |
| --- | --- | --- | --- |
| 多会话 | 一个进程，多个 thread；有共享 daemon | 一个进程，一个会话 | 协议支持多个 session，实现各异 |
| 追加要求 | `turn/steer`、`thread/queue/*` | 流式输入排队 | 无，只能 cancel 后重新 prompt |
| 取消 | `turn/interrupt` | interrupt（未实测） | `session/cancel` |
| 进度事件 | item / plan / diff 流 | stream-json 消息流 | `session/update` |
| 审批 | `item/*/requestApproval` | `canUseTool`、`--permission-prompt-tool` | `session/request_permission` |
| 续接 | `thread/resume`、`thread/fork` | `--resume`、`--fork-session` | `session/load`、`session/resume` |
| 结构化结果 | `turn/start.outputSchema` | `--json-schema`（未实测） | 无 |
| 目标 | `thread/goal/*` | 无 | 无 |

Codex app-server 作为首选工作者，ACP 作为通用接入，Claude Code 按需原生驱动。harness 版本锁定，CI 用 `codex app-server generate-json-schema` 比对协议差异。

## 模块与现有代码

| 新模块 | 来源 |
| --- | --- |
| 渠道：QQ 私聊（OneBot v11）、网页控制台、语音 | `reply/delivery`、`reply/voice`、语音服务、`management-console` |
| 事件与调度：唤醒来源、队列、合并、频率上限、运行日志 | `reply/runtime` 的排队与打断；新增计划与事件来源 |
| 主智能体循环与上下文组装 | `reply/pipeline`、`reply/prompt`、`presets`（改为分段系统提示词） |
| 记忆与笔记 | `memory` |
| 目标、计划、活动视图 | 新增；管理端增加页面 |
| 工具：联网、附件、教务、超星、原神、异环、OJ 等 | `web-run`、`attachment` 和各业务模块，去掉 Koishi 外壳 |
| 委派与工作者驱动 | 新增 |
| 权限：规则、审查、只读模式 | `tool-policy` 扩展 |
| 模型接入 | `model-config`、`codex-oauth`、`copilot-oauth`、magpie |
| 删除 | `shared/chatluna`、`model-runtime`、`model-guard`，以及 `native-feature-chat` 中与 ChatLuna 相关的部分 |

去掉 Koishi 的部分不变：

- 自写 OneBot v11 客户端；目前实际只用到 `sendMessage`、`sendPrivateMessage`、`getGroupMemberList`、`getRecord`、两处 `_request` 和撤回事件；
- HTTP 沿用 `src/control` 的方式；
- 配置 Schema 换成 zod；
- 32 张表迁到 SQLite；
- 卡片渲染直接使用 puppeteer-core 或 `@napi-rs/canvas`。

## 群聊扩展（后续）

群聊作为渠道之一接入，规则参照 Dots 的 Slack 做法：只有主人能指挥智能体，其他成员的消息只作为上下文。是否在群聊中开放委派由规则单独控制，默认关闭。现有的自然触发、群聊窗口和多段回复，届时作为群聊渠道的行为层保留。

## 分阶段

| 阶段 | 内容 | 通过条件 |
| --- | --- | --- |
| P0 核心 | `src/core` 契约，加 lint 禁止 import koishi、chatluna、langchain；运行日志；主智能体循环；网页控制台渠道；Codex 工作者驱动；确定工作者的机器与账号 | 主人对话、委派、进度、追加、停止、审批、交付全流程跑通；重启后不重复发送 |
| P1 常驻 | 计划任务、自我安排唤醒、目标与预算、活动视图、规则四档与审查 | 计划任务按时执行；后台只读得到验证；唤醒原因可追溯 |
| P2 QQ 私聊与去 Koishi | OneBot 客户端、私聊渠道、业务模块改为工具、数据库迁移 | 现有私聊功能回归；km6 部署 |
| P3 事件与记忆 | 校园和外部服务的事件来源、笔记的证据与后台整理 | 事件唤醒有频率上限；笔记变更可审计 |
| P4 扩展 | 群聊渠道、ACP 多 harness、连接 knix | 按功能分别验收 |

## 未验证与风险

- 工作者在 km6 以哪个账号、哪套配置、哪个模型运行，尚未确定。
- 主智能体选用的模型在长期任务中做规划、写任务说明的质量未评估。
- Claude Agent SDK 的中断细节、OpenCode 的前缀开销、dsh 是否支持 ACP，未实测。
- 主动唤醒与计划任务的费用需要监控；时间预算只能起指导作用，需要硬性的 token 上限兜底。
- harness 迭代很快，靠版本锁定和契约测试控制协议变化。

## 来源

- [Grok Bot 与 Dots 调研](always-on-agent-products-2026-10-21.md)
- Codex app-server 协议：本机 `codex app-server generate-ts`（0.157.1，含 `--experimental`）；[Codex as a platform](https://developers.openai.com/blog/codex-as-a-platform)
- ACP：[Session setup](https://agentclientprotocol.com/protocol/session-setup)、[vscode-acp](https://github.com/formulahendry/vscode-acp)、[kodizm/acp](https://github.com/kodizm/acp)
- 实测脚本与原始输出保存在会话临时目录，未入库。
