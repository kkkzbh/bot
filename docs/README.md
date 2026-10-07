# 项目文档

日常开发从 [项目说明](../README.md) 开始。生产部署和恢复见 [部署说明](../scripts/deploy/README.md)，脚本入口见 [脚本说明](../scripts/README.md)，独立语音服务见 [服务说明](../services/README.md)。

## 架构与运行契约

`architecture/` 说明模块归属、数据流和跨模块约束。

| 主题 | 文档 |
| --- | --- |
| 对话路由、上下文、压缩与发送恢复 | [原生对话链路](architecture/dialogue-core.md) |
| 工具权限与管理归属 | [智能体能力与管理边界](architecture/agent-capability-architecture.md) |
| 附件、共享工作区与文件交付 | [智能体与文件能力](architecture/agent-file-capabilities.md) |
| OAuth 请求与模型协议 | [Codex 桥接契约](architecture/codex-bridge-contract.md) |
| 功能命令的模型上下文与帮助查询 | [命令上下文](architecture/native-feature-context.md) |
| 历史回写与发送回执 | [历史与投递确认](architecture/reply-history-reconciliation.md) |

## 功能说明

`features/` 说明功能用法、数据规则和故障边界。

| 功能 | 文档 |
| --- | --- |
| 志愿汇与河北大学二课 | [校园模块](features/campus-modules.md) |
| 群聊总结 | [群聊总结](features/group-summary.md) |
| 用户记忆与向量检索 | [用户记忆](features/memory.md) |
| 编程竞赛查询与排行榜 | [Codeforces](features/codeforces.md) |
| 异环账号、查询、资料和订阅提醒 | [异环](features/nte.md) |

## 开发与维护

| 主题 | 文档 |
| --- | --- |
| 仓库目录、生成产物与运行数据 | [目录与清理](development/repository-layout.md) |
| 测试职责、夹具、隔离与验证命令 | [测试政策](development/testing-policy.md) |

## 调研、验收与设计

| 目录 | 内容 |
| --- | --- |
| [research/](research/README.md) | 按日期保存来源、方案比较和设计依据 |
| [validation/](validation/README.md) | 按日期保存版本、测试结果、生产验收及验证边界 |
| [design/](design/README.md) | 保存界面设计说明、概念图和生成提示词 |

架构和功能文档随实现更新。历史记录保留当时的版本、命令和结果，阅读时以记录中的日期与验证范围为准。

文档正文和标题统一使用简体中文；产品名称、命令、配置键、协议字段和路径保持原名。已有权威定义的字段、默认值和类型优先链接源码。修改文件位置或标题时同步更新链接；原始日志和临时调查产物放在 `.runtime/tmp/`。
