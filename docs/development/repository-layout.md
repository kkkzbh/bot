# 仓库目录与清理

## 源码与维护入口

| 目录 | 职责 |
| --- | --- |
| `src/` | Koishi 插件、共享契约与应用控制代码 |
| `services/` | 独立语音服务源码、依赖清单与就绪检查，见 [服务说明](../../services/README.md) |
| `scripts/` | 按构建、部署、运行、探针与维护组织操作入口，见 [脚本说明](../../scripts/README.md) |
| `tests/` | 按被测模块组织测试和夹具，见 [测试目录说明](../../tests/README.md) |
| `config/` | 环境模板、后端构建配置与测试配置 |
| `docs/` | 架构、功能、开发、调研、验收与设计文档，见 [文档索引](../README.md) |

`src/plugins/` 只放 Koishi 插件，每个子目录由 `koishi.yml` 装载。`src/` 下的其余目录是供插件使用的库：`shared/` 是跨插件的解析、会话与输出，其中 `shared/chatluna/` 是 ChatLuna 适配层：聊天链挂载、会话与历史读写、以及插件使用的 ChatLuna 类型和工具都从这里取得，ChatLuna 的内部模块路径只允许出现在这里和扩展 ChatLuna 本身的 `web-run`、`model-runtime` 中，`model-config/` 是模型配置与解析，`codex-oauth/`、`copilot-oauth/` 是 OAuth 模型桥接，`admin/` 是管理 API 契约，`types/` 声明插件服务的类型。库不导入插件；`types/` 只能以 `import type` 引用插件类型。插件之间只经由对方的 `index.ts` 互相引用。这些规则由 `tests/architecture/plugin-structure.test.ts` 检查。`control/` 是独立的 `qqbot-control.service` 入口。

部署脚本与说明由 `scripts/deploy/` 管理，辅助模块跟随所属功能目录。控制台前端源码与构建配置位于 `src/plugins/management-console/client/`，资源随插件构建到 `dist/plugins/management-console/client/`。

根目录的 `tsconfig.json` 供编辑器发现，`koishi.yml` 是运行配置入口。真实环境文件用于本地启动和首次部署，不进入 Git；密钥存放与生产操作见 [部署说明](../../scripts/deploy/README.md)。

## 生成产物与运行数据

| 位置 | 内容与清理规则 |
| --- | --- |
| `build/`、`dist/` | 构建产物，可通过构建重建 |
| `node_modules/` | 依赖安装目录，可通过锁文件重建 |
| `data/` | 同时保存版本管理的预设、表情素材和持久运行数据；按具体文件确认用途，保留数据库、上传文件、模型权重与参考音频 |
| `data/fonts/` | 本地字体素材 |
| `.runtime/` | 本地支撑状态，包括认证、密钥和上游语音代码；按所属任务或服务处理 |
| `.runtime/tmp/` | 构建、探针和临时调查产物；任务结束后清理该任务拥有的文件，保留仍被使用的锁与所有权日志 |
| `.runtime/tmp/deploy-cache/` | 可复用的部署下载缓存 |
| `.venv-voice-tts/` | 现有语音 Python 环境，解释器配置引用此目录 |

可安全重建且会由构建、测试或运行命令反复生成的文件加入 `.gitignore`。Python 环境含有绝对路径，调整位置需要重建环境、同步解释器引用并验证启动。生产持久目录的边界由部署说明统一维护。
