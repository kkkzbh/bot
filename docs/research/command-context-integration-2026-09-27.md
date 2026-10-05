# 命令上下文接入的设计依据

日期：2026-09-27。当前契约见 [命令回复上下文与插件知识](../architecture/native-feature-context.md)，执行证据见 [验证记录](../validation/command-context-integration-2026-09-27.md)。

调研时，本地与 km6 部署提交均为 `db06e3d00946e145db1851be57ac30a514e14633`。只读检查发现生产库保留 77 组功能命令交互，全部位于所属会话的历史父链上；18 条课表结果中有 15 条仅保留图片摘要，5 条学习通菜单结果也全部只有摘要。因此优先补足现有历史桥接的实际内容。

卡片渲染前已有展示 view，适合同时生成模型可读正文。这条数据流可确定性保留数值与脱敏边界，避免自生成卡片再经 OCR 带来的成本和误读。

插件知识由插件提供，命令语法和别名取自真实注册定义。模型通过只读帮助工具按需查询，满足功能发现、参数解释和命令纠错；常规聊天每轮只需要工具入口说明。

已安装 Koishi 的 `Session.send` 在底层发送异常时可能返回空回执，历史桥接据此要求确认回执后写入。

资料：

- [Koishi 消息 API](https://koishi.chat/en-US/api/platform/message.html)
- [回复历史与投递确认](../architecture/reply-history-reconciliation.md)
- [Agent 能力架构](../architecture/agent-capability-architecture.md)
- [测试政策](../development/testing-policy.md)
