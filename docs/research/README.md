# 调研与设计依据

保存调研日期、来源、方案比较和推断边界。当前架构与功能契约见 [文档索引](../README.md)，执行结果见 [验收记录](../validation/README.md)。

| 日期 | 主题 |
| --- | --- |
| 2026-10-23 | [任务委派：把活交给 Codex](task-delegation-2026-10-23.md) |
| 2026-10-23 | [多类消息：图片、文件、代码、HTML 怎么发](multimodal-send-2026-10-23.md) |
| 2026-10-22 | [回复协议：一次 `send` 交付一组消息](reply-protocol-2026-10-22.md) |
| 2026-10-22 | [上下文组装：只追加的对话记录](context-assembly-2026-10-22.md) |
| 2026-10-22 | [常驻智能体的系统提示词与人设](system-prompt-design-2026-10-22.md) |
| 2026-10-22 | [Claude Duet 的常驻智能体设计调研](claude-duet-2026-10-22.md) |
| 2026-10-22 | [运行中途收到新消息的处理](mid-turn-input-2026-10-22.md) |
| 2026-10-21 | [外循环 V1 实施计划](outer-loop-v1-plan-2026-10-21.md) |
| 2026-10-21 | [移除 Koishi 的迁移方案](koishi-removal-2026-10-21.md) |
| 2026-10-21 | [个人常驻智能体设计](always-on-outer-loop-2026-10-21.md) |
| 2026-10-21 | [Grok Bot 与 Dots 的常驻智能体设计调研](always-on-agent-products-2026-10-21.md) |
| 2026-10-07 | [异环功能与数据来源调研](nte-features-2026-10-07.md) |
| 2026-09-27 | [命令上下文接入的设计依据](command-context-integration-2026-09-27.md) |
| 2026-09-24 | [ChatLuna 原生实现与迁移设计](chatluna-native-core-2026-09-24.md) |
| 2026-09-24 | [定时任务检查与选型](scheduler-review-2026-09-24.md) |
| 2026-09-23 | [聊天与任务型机器人框架选型](bot-framework-selection-2026-09-23.md) |
| 2026-09-14 | [自然聊天提示词调研](natural-conversation-2026-09-14.md) |

新增调研文件采用 `<主题>-YYYY-MM-DD.md` 命名，说明证据来源、适用版本与尚未验证的推断。后续实现和验收通过链接关联，调研结论保持其原始日期范围。
