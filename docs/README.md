# 项目文档

按任务读取对应文档。运行命令见根目录 README，生产操作见 [部署说明](../deploy/README.md)，辅助入口见 [脚本说明](../scripts/README.md)。

| 任务 | 当前说明 |
| --- | --- |
| 主聊天、上下文、压缩与发送恢复 | [自然对话核心](dialogue-core.md) |
| Agent 权限与能力归属 | [能力架构](agent-capability-architecture.md) |
| 附件、工作区和文件交付 | [文件能力](agent-file-capabilities.md) |
| OAuth 模型传输 | [桥接契约](codex-bridge-contract.md) |
| 命令卡片的模型上下文、插件知识查询 | [命令上下文](native-feature-context.md) |
| 原生功能和自动任务的 ChatLuna 历史写入 | [历史一致性](reply-history-reconciliation.md) |
| 志愿汇与二课 | [校园模块](campus-modules.md) |
| 群聊总结命令、消息池和模型窗口 | [群聊总结](group-summary.md) |
| 用户记忆分层、原文记录与 embedding 服务 | [用户记忆](memory.md) |
| Codeforces 查询与排行榜 | [Codeforces](codeforces.md) |
| 添加或修改测试 | [测试政策](testing-policy.md) |

`validation/` 保存特定日期、版本和测量边界下的验收证据；`research/` 保存来源与设计依据。两者按需查阅，当前行为以实现和上表中的契约为准。

测试集的审查范围、整改与验证结果见 [2026-09-26 测试审查](validation/test-suite-audit-2026-09-26.md)。

## 维护边界

保留能指导操作、解释关键设计原因、定义跨模块契约或支持复现的内容。配置字段、命令列表和类型已有权威定义时，优先链接其定义。

修改实现时同步更新对应契约。已完成的迁移待办、失效命令、重复的实现描述和被替代的协议应删除；Git 保留历史。一次验收的测试数量、延迟和提交号放入 `validation/`，不要混入当前行为描述。临时日志和原始探测输出放入 `.runtime/tmp/`。

## 本地目录与清理

- `src/`、`tests/`、`scripts/`、`deploy/`、`config/`、`docker/` 与 `docs/` 保留一级入口。
- 控制台前端源码和构建配置由 `src/plugins/management-console/client/` 管理，前端资源随插件构建到 `dist/plugins/management-console/client/`。
- `config/` 保存环境模板、后端构建配置与测试配置；通过项目脚本显式加载。根目录的 `tsconfig.json` 供编辑器发现，`koishi.yml` 与真实环境文件保留运行入口。
- `data/fonts/` 保存本地字体素材。
- `dist/` 和 `node_modules/` 是构建与依赖工具的固定入口，可通过构建和安装重建。
- `data/` 同时包含版本管理的预设、表情素材和持久运行数据；清理前按具体文件确认用途。数据库、上传文件、模型权重与参考音频保留。
- `.runtime/` 保存本地支撑状态，包含认证、密钥和上游语音代码；不能整目录清空。
- `.runtime/tmp/` 保存构建、探针和临时调查产物。退出中的任务仍可能使用锁与所有权日志；任务结束后清理其拥有的临时文件。`deploy-cache/` 是可复用的下载缓存。
- `.venv-voice-tts/` 是现有语音 Python 环境。后续迁往 `.runtime/venvs/voice-tts/` 时，需要重建环境并同步解释器配置、管理端默认值和服务引用，再验证语音启动；直接移动会留下绝对路径。
