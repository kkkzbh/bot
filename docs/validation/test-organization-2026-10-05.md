# 测试目录组织验证：2026-10-05

## 目录与职责

测试按当前源码职责组织，`tests/` 根目录只保留入口说明。插件测试位于 `tests/plugins/<模块>/`；管理共享契约、应用控制、配置和脚本分别拥有对应目录。跨插件协作位于 `tests/integration/`，静态边界位于 `tests/architecture/`，跨业务准备工具位于 `tests/support/`。完整入口见 [测试目录说明](../../tests/README.md)，规则见 [测试政策](../development/testing-policy.md)。

文件名表达模块内部的行为。本地集成边界使用 `.integration.test.ts`；单个模块内的集成用例继续靠近该模块。现有递归收集规则与 worker 上限保持有效。

校园认证测试分别归入认证核心、志愿汇、二课与共享缓存；两个校园模块之间的命令协作单独验证。回复运行时围绕排队、首次引用、中断和取消组织。回复发送夹具分别由环境设置、插件装配和消息数据三个文件拥有，用例直接导入所需部分。

## 行为保护核对

- 目录迁移涉及 186 个测试文件和 17 个准备文件。迁移过程逐文件核对内容，路径字面量调整以外的内容保持一致。
- 对整理前的 1243 处 `it` / `test` 用例定义，规范化模块路径与夹具名称后逐项比较语法内容。原有断言、参数化输入、skip、todo 和 fails 标记全部保留。
- 校园混合文件的 31 处用例定义与回复运行时的 21 处用例定义分别校验拆分前后的测试主体。回复发送夹具的 36 处声明与注册各自有唯一归属。
- 8 份校园接口 JSON 响应按提供方归属移动，逐字节核对数据保持一致。
- 695 处相对模块引用均可解析；此次更新的现行文档链接均可解析。历史审查中记录的命令保留其执行当时的路径。

本次提交的暂存内容独立导出后，使用已提交的源码和脚本运行全量验证，共 200 个文件、1534 个用例。工作区的部署脚本整理另有一个新增验证文件，包含两个执行用例；工作区全量结果为 201 个文件、1536 个用例。这次测试整理保留原有行为保护，提交范围为测试及相关说明。

## 验证结果

| 检查 | 结果 |
| --- | --- |
| `pnpm test`（提交快照） | 200 个文件、1534 个用例通过；本地单次执行 21.46 秒 |
| `pnpm typecheck`（提交快照） | 通过，包含测试与未使用声明检查 |
| `pnpm test`（工作区） | 201 个文件、1536 个用例通过；本地单次执行 20.48 秒 |
| `pnpm typecheck`（工作区） | 通过 |
| `pnpm exec vitest run --config config/vitest.config.ts tests/plugins/campus-auth-core tests/plugins/zyh tests/plugins/hbu-second-class tests/plugins/shared/versioned-json-cache.test.ts tests/integration/campus-commands.integration.test.ts` | 12 个文件、36 个用例通过 |
| `pnpm exec vitest run --config config/vitest.config.ts tests/plugins/reply/transport` | 11 个文件、100 个用例通过 |
| 测试主体、参数化输入、夹具归属、相对引用和文档链接核对 | 通过 |
| `git diff --check` 与测试文件空白检查 | 通过 |

提交快照的全量与类型检查日志保存在 `.runtime/tmp/test-organization-commit/`。工作区全量日志、类型检查日志与组织核对结果保存在 `.runtime/tmp/test-organization-research/`。
