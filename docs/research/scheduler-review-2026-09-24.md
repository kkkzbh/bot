# 小祥定时任务检查与选型

落地与生产验收结果见 [原生定时任务部署验收](../validation/native-trigger-acceptance-2026-09-24.md)。

检查日期：2026-09-24。生产环境：km6。检查方式：只读 SQLite、服务状态、部署清单、官方 npm 安装产物及上游源码、官方文档。此次没有修改生产任务、补发历史提醒或切换调度系统。

## 生产现状

- Koishi 服务 active，运行版本 b9a73207febabc7a2bad231ebcebfbaf64ee5b84。
- 最近 7 天的 automation_job_run 中有 55 次失败，原因均为旧来源房间不存在：房间 107 共 12 次、111 共 6 次、125 共 37 次。失败发生在来源会话解析阶段，发送尚未开始。
- 2026-09-24 07:30（UTC+8），任务 1 的运行 1195 状态为 succeeded，deliveryState 为 reconciled，有输出及发送回执记录。这是数据库证据，本次没有通过 QQ 客户端独立回读。
- 目前 9 个 active 任务的 sourceConversationId 均可在 chatluna_conversation 中找到。新版 resolveCurrentRoom 已按该字段解析会话。因此历史失败不能直接用于判断最新部署仍有同一个问题；其余任务需要下一次运行或隔离验收确认。
- 原生 chatluna_trigger、chatluna_trigger_run 及旧 chatluna_trigger_task 表均为空，现有任务仍由我们的 automation 插件执行。

## 方案比较

| 方案 | 核验结果 | 建议 |
| --- | --- | --- |
| ChatLuna Agent Trigger V2 | 已安装的官方 agent 1.0.45 包含完整实现；数据库任务及运行记录、once/cron/calendar/interval/window、时区、skip/fire_once 错过执行策略、启动中断恢复、同任务并发阻止、模型及工具白名单、目标群/私聊、任务管理工具及 WebUI | 首选迁移目标，先完成生产隔离验收 |
| plugin-common cron + Koishi schedule/echo | 官方文档支持模型创建定时命令和消息提醒 | 适合简单提醒；需要执行 Agent 任务时，原生 Trigger 更直接 |
| chatluna-spark | 提醒、跟进、节日问候；底层复用 Agent Trigger V2；GitHub 显示 2026-09-11 已归档 | 本次不引入，减少依赖和维护层次 |
| 自有 automation | 两个主体文件共 2435 行，含时间解析、调度、临时会话、输出处理和发送恢复 | 作为迁移验收前的运行实现；原生验收通过后删除重复核心 |

原生能力判断同时检查了 node_modules/koishi-plugin-chatluna-agent/lib/index.cjs。官网 Trigger 说明仍有较旧的 provider 展示，V2 细节以已安装包和对应源码为准。源码审阅能够确认功能实现，不能代替端到端可靠性测试。

## 接入边界与验收

推荐由原生 Trigger 拥有任务状态、时钟、模型执行和管理工具。QQBot 只保留确有需要的 QQ 输出、业务工具与权限适配，通过公开 API 接入，保持官方包零补丁。

1. 自然语言创建一次性和周期任务，验证 Asia/Shanghai 时间、取消、修改、普通用户只能管理自身任务。核对原生 trigger 工具权限，避免沿用当前工具目录中把它归入自有 automation 的说明和归属。
2. 显式选择原生 conversation 策略（route/task/fresh/existing）及 sakiko 预设，验证连续对话及角色效果。独立任务可用 task；依赖当前对话的任务可用 route。应按任务语义选择，避免所有任务依赖旧房间编号。
3. 以测试任务验证重启前后执行、过期跳过/补执行一次、同任务并发和失败日志。重启中断恢复不等于发送恰好一次，需要单独验证发送中断边界。
4. 验证带工具的任务，例如容器写文件后报告结果；业务工具须保留创建者身份和白名单。
5. 验证原生 invoke 的 QQ 输出与当前 QQBot 输出协议、文件、语音及历史记录的接入关系。当前自有自动化有独立发送回执和不确定投递恢复逻辑，尚未证明原生发送具有等价保证。
6. 导出现有 9 个任务，核对目标、创建者、目标内容、时区及周期；通过原生 API 导入并验收后切换，避免两套系统同时执行同一任务。迁移前保留备份与明确映射。

结论：原生已经具有值得采用的完整调度实现，当前没有必要继续扩建自有调度核心。是否能完整删除自有自动化，应以以上接入验收结果决定；本次仅完成检查和选型，没有声称完成原生定时任务真实发送测试。

## 来源

- [ChatLuna Agent 官方文档](https://chatluna.chat/ecosystem/plugin/extension-agent.html)
- [ChatLuna 定时命令官方文档](https://chatluna.chat/guide/model-plugin-system/cron.html)
- [Agent Trigger 上游源码](https://github.com/ChatLunaLab/chatluna/tree/v1-dev/packages/extension-agent/src/trigger)
- [Trigger 服务及恢复逻辑](https://github.com/ChatLunaLab/chatluna/blob/v1-dev/packages/extension-agent/src/service/trigger.ts)
- [Spark 项目与归档状态](https://github.com/vioaki/koishi-plugin-chatluna-spark)

检索结果保存在工作区 `.runtime/tmp/scheduler-research/search.json`。生产检查未在本文记录用户标识、任务完整内容或凭据。
