# 测试入口

测试要求见 [测试政策](../docs/testing-policy.md)。运行全量检查用 `pnpm test`，按文件名前缀筛选用 `pnpm test hbu-jw-`。

| 业务范围 | 文件前缀与分工 |
| --- | --- |
| 管理 API | `admin-api-`：路由和访问控制、模型、应用配置、角色预设、语音 |
| 管理运行服务 | `admin-runtime-manager-`：环境文件、systemd 状态、重启任务、设置、语音网关 |
| Codex OAuth 桥接 | `codex-oauth-bridge-`：私有状态、版本元数据、登录、模型目录、响应流 |
| 教务 | `hbu-jw-`：绑定、缓存、成绩、课表、选课、考试、CAS、HTTP、页面和命令权限 |
| 原神 | `genshin-`：绑定、抽卡、菜单、渲染、设备标识、前瞻兑换码、提供方客户端和路由 |
| 群聊探针 | `probe-local-bot-`：入口、测试语料、发送捕获与终止判断、隔离状态清理 |
| 回复与语音 | `qq-voice-`：启动配置、能力探测、独立发送、队列、输入、恢复、提示词、文字、语音、表情和失败处理 |
| 回复流水线 | `reply-pipeline-`：输入、结构化协议、提及、动作、文本协议 |
| 网页工具 | `web-run-`：Schema、能力生命周期、提供方、编排、PDF 与引用 |
| 部署 | `deploy-runtime.test.ts` 验证事务恢复和生成产物；`deploy-ownership.test.ts` 执行权限模块；`deploy-backup-retention.test.ts` 验证两份历史保留、锁与清理边界 |
| 群聊总结 | `group-summary.test.ts` 验证真实 SQLite 消息池、分批总结、送达后消费和并发边界 |
| 对话链 | `chat-chain-order.test.ts` 在 ChatLuna 真实内置中间件图上装载本项目插件，验证一轮回复的执行顺序，以及关闭可选插件后链仍可构建 |

`*-fixture.ts` 保存各业务共享的最小准备过程，用例继续直接导入待测模块。包含框架模拟注册的 fixture 必须通过文件首行的副作用导入先于运行时模块加载，随后再导入所需辅助函数；整理导入时保留这个顺序。

`temporary-directory.ts` 在工作区 `.runtime/tmp/` 创建用例目录，并在用例结束时统一清理。网页工具 fixture 负责 Koishi 实例的生命周期，创建时即登记清理，初始化失败也会释放资源。

部署权限用例执行真实目录创建、权限修改、文件检查与删除。需要系统账号的 `chown`、`chgrp` 和 `install` 的归属参数在命令边界捕获；测试不会修改主机账号或启动服务，也不代表完整生产安装已经验收。
