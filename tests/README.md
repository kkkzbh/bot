# 测试入口

测试要求见 [测试政策](../docs/development/testing-policy.md)。测试按被测代码的职责归属组织；`tests/` 根目录只放本说明。新增用例先找到对应模块，再选择所保护的行为。

## 目录归属

| 目录 | 保护范围 |
| --- | --- |
| `plugins/<模块>/` | 对应 `src/plugins/<模块>/` 的行为与本地集成契约 |
| `plugins/reply/` | 流水线、对话输入、提示词、运行时、模态、交付、语音与发送入口 |
| `plugins/reply/transport/` | 回复插件发送入口的文字、语音、表情、队列、恢复与失败处理 |
| `plugins/admin-api/api/` | 管理 API 的路由、模型、预设、记忆、语音与配置应用 |
| `plugins/admin-api/runtime/` | 管理运行服务的环境文件、systemd、重启、设置与语音网关 |
| `plugins/management-console/client/` | 管理客户端的模型页面、模型目录与运行状态 |
| `shared/` | `src/shared/` 的共享解析、权限、会话、输出、Schema 和缓存契约 |
| `model-config/`、`codex-oauth/`、`copilot-oauth/` | 对应 `src/` 下的模型配置与 OAuth 桥接 |
| `admin/` | `src/admin/` 的共享 API 契约 |
| `control/` | 应用控制及其 HTTP 边界 |
| `scripts/build/` | 构建与启动产物契约 |
| `scripts/deploy/` | 部署恢复、权限、备份、配置验证与迁移脚本 |
| `scripts/runtime/` | LLBot、PMHQ 等进程入口 |
| `scripts/probes/` | 探针脚本的语料、捕获、终止与清理逻辑 |
| `config/` | Koishi 配置、默认值、环境变量与重载契约 |
| `core/` | `src/core/` 外循环的调度、运行循环与工具契约 |
| `host/` | `src/host/` 的 SQLite 存储、模型客户端与 HTTP 接口 |
| `architecture/` | 静态模块与命令边界 |
| `integration/` | 跨插件协作、ChatLuna 适配、功能菜单与校园命令协作 |
| `support/` | 多个业务模块共用的最小准备工具 |

文件名描述模块内的行为，例如 `plugins/reply/runtime/cancellation.test.ts`。目录已经表达模块名称时，文件名直接描述行为。涉及多个模块的用例，以其保护的契约确定归属；多个模块之间的协作关系放在 `integration/`。

`*.integration.test.ts` 标识已明确的本地集成边界，包括真实 SQLite、文件系统、子进程、HTTP 服务或插件装配。具体依赖仍需查看用例；测试文件名不能代替对模拟边界的审查。线上 QQ 与模型探测使用项目探针入口单独执行。

## 运行方式

- 全量：`pnpm test`。
- 单个模块：`pnpm test tests/plugins/hbu-jw/`。
- 单个行为：`pnpm test tests/plugins/reply/runtime/cancellation.test.ts`。
- 本地集成：`pnpm test .integration.test.`。
- 类型检查：`pnpm typecheck`，包含 TypeScript 测试与未使用声明检查。

测试配置递归收集 `tests/**/*.test.{ts,js}`，共享准备文件和响应数据不会作为测试入口执行。worker 上限为 4，低核机器按可用并行度降低。

## 夹具与数据

单文件专用的准备过程留在该文件；同模块多个用例复用时，放入邻近的 `fixtures.ts` 或 `fixtures/`。`support/` 只放跨业务复用的工具；用例继续直接导入待测模块，关键输入和预期结果保持直观。

回复发送夹具的职责分别由以下文件拥有，用例直接导入所需文件：

- `plugins/reply/transport/fixtures/setup.ts`：框架入口、模拟注册、日志捕获与环境恢复。
- `plugins/reply/transport/fixtures/harness.ts`：插件装配和可控的服务边界。
- `plugins/reply/transport/fixtures/messages.ts`：会话、模型消息、音频与表情测试数据。
- `plugins/reply/transport/fixtures/structured-reply.ts`：模型结构化回复的测试编码。

这些用例在可控的服务边界上装配回复插件，ChatLuna、原生历史与提示片段均为模拟，因此不使用 `.integration` 后缀；回复链路与 ChatLuna 真实中间件图的协作由 `integration/chat-chain-order.integration.test.ts` 覆盖。

含有框架模拟注册的 fixture 通过文件首行的副作用导入，先于运行时模块加载，再导入其辅助函数。`support/koishi-runtime-fixture.ts` 显式选择生产插件使用的 CommonJS 入口。

校园接口响应数据位于各模块的 `fixtures/responses/`，由对应模块的 `fixtures/protocol.ts` 相对自身路径读取。其他资源也应靠近消费它们的测试，避免依赖测试文件原来的目录深度。

`support/temporary-directory.ts` 在工作区 `.runtime/tmp/` 创建用例目录，并在用例结束时清理。网页工具 fixture 登记 Koishi 实例的清理责任，初始化失败也会释放资源。

部署权限用例执行真实目录创建、权限修改、文件检查与删除。需要系统账号的 `chown`、`chgrp` 和 `install` 归属参数在命令边界捕获，测试不改变主机账号或启动服务。
