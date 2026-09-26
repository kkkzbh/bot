# 测试集审查：2026-09-26

## 结论与范围

测试集存在需要整改的冗余、失真和稳定性问题，主要集中在测试自己实现依赖、只检查源码字符串、真实时间等待和未使用的旧夹具。已有的 SQLite 事务、权限隔离、发送回执和部署故障恢复测试仍有明确价值。

审查从功能清理后的 113 个测试文件、1348 个用例开始，进行了文件与模式扫描、类型检查，并重点检查消息发送、结构化输出、偏好持久化、提示词、部署和探针测试。随后继续处理大型测试的职责划分和安装器权限验证。当前为 165 个测试文件、1358 个用例，最大的测试文件为 918 行。文件数增长来自按职责拆分；用例数量增长主要来自真实数据库隔离和安装器权限覆盖。

首轮测试与夹具净减少 458 行。后续把 9 个大文件中的准备逻辑集中到 fixture，并添加执行测试；移入 fixture 的代码不计作删除。未声称逐行审查了全部测试，也未通过测试数量推断缺陷覆盖率。

## 已完成的整改

| 问题与证据 | 处理与保留的保护范围 |
| --- | --- |
| `structured-reply-schema-contract.test.ts` 自写 JSON Schema 校验器，与正式校验器可能具有不同语义 | 使用 Ajv 验证提供方 Schema，与运行时 Zod 共同执行已有 118 个契约用例；保留独立的接受/拒绝预期 |
| 回复发送测试自写 Koishi 消息元素工厂、解析器和 Schema 替身 | 加载运行时真实 CommonJS 实现；保留外部调用和诊断边界的模拟，92 个发送相关用例通过 |
| 部分发送测试会为消息间隔真实等待数秒 | 6 个用例改为虚拟计时并等待任务完成，统一恢复计时器与间谍；本次全量执行中该文件的用例耗时 359 ms |
| `reply-modality-preference-store.test.ts` 用 Map 自己实现联合主键，无法证明真实数据库隔离正确 | 改用每用例独立的 SQLite；覆盖平台、机器人、用户、会话四个维度的隔离，以及持久结果、更新和无变化时不写入 |
| 探针测试通过变量名存在来断言脚本能力 | 删除大段源码清单，实际持有文件锁后启动隔离副本，验证第二个探针在访问运行时之前被拒绝；保留已有所有权与恢复用例 |
| 部署测试重复检查旧名字、源码调用和格式 | 环境模板通过解析后的字段验证，保留执行部署事务的故障注入测试；补上恢复前置进程的启动错误和退出码检查 |
| 提示词测试重复覆盖现有角色/权限测试，并列举已删除协议名 | 删除 `chatluna-prompt-pollution.test.ts`，在 `prompt-assembly.test.ts` 保留当前消息角色契约与信任边界验证，去掉对应旧协议断言 |
| 类型检查发现 30 项未使用声明诊断 | 删除旧导入、夹具和辅助函数，补齐未等待的准备任务；在根 TypeScript 配置启用未使用声明检查，构建配置直接继承 |
| 默认扫描范围过宽、执行并发随机器 CPU 数量增长 | 只收集 `tests/**/*.test.{ts,js}`，worker 上限为 4；此前高并发曾出现部署用例超时及 worker 退出，本次在正常入口验证通过 |

## 故障识别验证

临时从偏好表主键中移除 `botSelfId`，运行对应隔离用例。测试按预期失败，错误来自真实 SQLite 的唯一约束冲突。随后逐字节恢复源文件，重新运行偏好与提示词测试，29 个用例通过。故障注入未留下运行时代码修改。

这验证了新测试能够发现一类真实的主键退化；不等同于对整个项目进行变异测试或证明所有隔离缺陷都已覆盖。

## 按职责整理测试与共享准备

9 个大型测试文件按业务边界拆分，具体入口见 [测试目录说明](../../tests/README.md)。拆分保留原有用例，并集中共享夹具，防止复制准备代码。

- 教务、原神、管理 API 和回复流水线改用实际 Koishi 实现。教务文字断言验证解析后的可见文字；图片断言直接验证真实消息元素和资源类型。
- 教务群权限与未绑定状态用参数表覆盖各命令，每个输入仍独立报告结果，并检查查询和渲染边界没有被越权调用。
- 回复流水线直接构造提供方 JSON 字段，删除在测试中转换另一套输入协议的辅助逻辑。
- 管理 API 恢复全局变量和环境替换，运行服务测试恢复间谍；共享目录工具统一创建并清理工作区临时目录。
- 网页工具实例在创建时登记清理；启动失败也能停止实例并移除目录。用例中重复的清理包装随之移除。

## 安装器权限执行验证

权限准备逻辑由 `deploy/runtime-ownership.sh` 统一拥有，安装器在停栈与快照之后调用，部署包显式包含该模块。新增 10 个用例执行这个入口，覆盖：

- 共享目录、备份目录、认证状态、桥接密钥与 KEK 的最终文件权限，以及要求的账号归属操作。
- 容器主目录内部不被递归改为应用账号所有，临时认证文件清理保留无关文件。
- 可选密钥尚未创建、必需密钥缺失、相对路径、越界路径、未规范化路径、目录和符号链接。

测试执行真实文件系统操作，在命令边界捕获需要系统账号的归属参数，没有运行完整安装器或改变主机账号。原来的安装器权限源码字符串断言已移除。另将 KEK 权限临时改成 `0644`，成功触发测试失败；恢复源文件后再次通过，确认测试能发现密钥可被其他用户读取的退化。

## 验证边界

业务分支测试中仍有内存存储替身，用于可控的分支编排；涉及数据库主键、事务和持久化的改动，应由真实 SQLite 契约验证。管理端工具函数和构建不替代真实浏览器交互；本轮未新增浏览器自动化系统。静态模块边界与生成服务文件的协议字段检查继续保留。

## 验证记录

| 命令或检查 | 结果 |
| --- | --- |
| `pnpm test` | 165 个文件、1358 个用例通过，18.63 秒；本地单次观测，非性能基准 |
| `pnpm typecheck` | 通过，包含新增的未使用声明检查 |
| `pnpm admin:typecheck` | 通过 |
| `ONEBOT_SELF_ID=100000001 pnpm smoke:start` | 最小 Koishi 启动、Console 访问边界检查通过 |
| `pnpm build` | 通过，管理端构建完成，27 个本地插件的运行时产物验证通过 |
| `git diff --check` | 通过 |
| `bash -n deploy/deploy.sh deploy/installer.sh deploy/runtime-ownership.sh` | 通过 |
| `pnpm exec vitest run --config config/vitest.config.ts tests/deploy-ownership.test.ts` | 故障注入恢复后，10 个用例通过 |
| `pnpm exec vitest run --config config/vitest.config.ts tests/prompt-assembly.test.ts tests/reply-modality-preference-store.test.ts` | 最后调整提示词断言、恢复故障注入后，2 个文件、29 个用例通过 |
| `pnpm exec vitest run --config config/vitest.config.ts tests/reply-modality-preference-store.test.ts -t 'isolated by botSelfId'` | 仅在临时主键故障下运行，1 个用例按预期失败 |

原始输出保存在 `.runtime/tmp/test-cleanup-*.log` 和 `.runtime/tmp/test-maintenance-*.log`。本轮没有部署或启动本地 QQ/OneBot 完整栈。

## 依据

将行为契约、真实可控依赖和缺陷复现作为测试评审重点，依据 [Vitest 测试实践](https://vitest.dev/guide/learn/testing-in-practice.md)；对过度模拟和空泛断言的检查参照 [Vitest 测试评审指南](https://vitest.dev/guide/learn/writing-tests-with-ai.html)。

虚拟计时采用 [Vitest 计时器指南](https://vitest.dev/guide/mocking/timers)的方法。前端验收原则来自 [Testing Library 指导原则](https://testing-library.com/docs/guiding-principles)和 [Vitest 组件测试指南](https://vitest.dev/guide/browser/component-testing)。

Ajv 的编译校验方式参见 [Ajv Getting started](https://ajv.js.org/guide/getting-started.html)；Vitest 的默认并发行为参见 [maxWorkers 配置](https://vitest.dev/config/maxworkers.html)。这些资料提供判断依据，具体整改来自本仓库审查与执行证据。
