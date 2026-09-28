# Agent 能力与管理边界

ChatLuna 官方 Agent Console（`/chatluna-agent`）管理 MCP、工具、技能、Computer、子代理和定时任务。页面通过原生 Console 接口调用官方 runtime service，配置写入 `data/chatluna/agents/config.json`。

QQBot 提供 QQ 附件导入、群文件、文件发送、实时群聊窗口和 Web 等扩展工具。文件后端与访问边界见 [文件能力](agent-file-capabilities.md)，自动任务的部署配置见 [部署说明](../deploy/README.md#scheduled-tasks)。

## QQ 会话工具策略

原生注册与权限、QQBot 产品策略和会话范围共同决定工具是否可用。QQBot 的目录定义在 [`tool-policy-catalog.ts`](../src/plugins/shared/tool-policy-catalog.ts)，解析由 [`tool-policy`](../src/plugins/tool-policy/index.ts) 负责。

- 工具必须已注册、提供方可用，并满足原生权限和会话选择条件。
- QQBot 按 Agent / 自动任务链路、全局、群及私聊范围收紧可调用集合。
- 执行中交互与 `task` 子代理工具受 QQBot 产品策略限制。
- 教务选课工具由对应命令流程授权。
- `qqbot_feature_help` 提供插件功能与准确命令的只读查询，使用当前 session 计算功能可用范围，详见 [命令上下文](native-feature-context.md)。

工具和技能的原生配置在官方 Agent 页面编辑。QQBot 额外的范围覆盖通过 `GET/PATCH /api/admin/v1/agent/tools/policy` 读取和修改；它管理 QQBot 自身的策略数据。权限限制的交集会应用于模型实际取得的工具集合。
