# 脚本入口

生产完整栈在 `km6` 上运行。本地用于构建和测试；涉及运行中机器人进程的探针在目标运行主机执行。生产部署与恢复流程见 [部署说明](deploy/README.md)。

## 职责与目录

| 目录 | 职责 |
| --- | --- |
| `build/` | 编译运行产物、打包本地插件、检查源码边界和构建产物 |
| `deploy/` | 发布、安装与部署验收；`lib/` 管理事务、备份、权限与构建清单，`migrations/` 管理配置迁移，`systemd/` 生成服务与权限配置，`provision/` 准备依赖服务，`validation/` 校验部署配置 |
| `runtime/` | 按 Koishi、LLBot、PMHQ、语音服务组织启动入口；主机健康检查由此目录统一拥有 |
| `probes/` | 最小启动检查、聊天和模型探针、探针状态清理；`lib/` 保存探针实现与验收用例 |
| `maintenance/` | QQ 登录恢复、表情素材同步、语音模型准备和 Tailnet 入口维护 |

辅助模块跟随所属功能，目录名体现用途。新增入口应放入对应目录，并更新调用方与下表。

## 常用操作

以下路径相对于仓库根目录。

| 用途 | 入口 | 使用方式或调用方 |
| --- | --- | --- |
| 构建运行产物 | [build/build-runtime.sh](build/build-runtime.sh) | `pnpm build` |
| 验证运行产物 | [build/verify-runtime-artifacts.mjs](build/verify-runtime-artifacts.mjs) | `pnpm runtime:check`；构建、启动和部署调用 |
| 部署服务器 | [deploy/deploy.sh](deploy/deploy.sh) | `bash scripts/deploy/deploy.sh km6` |
| 部署验收 | [deploy/verify.sh](deploy/verify.sh) | 服务器上执行 `bash scripts/deploy/verify.sh full` |
| 保留并迁移插件配置 | [deploy/migrations/prepare-console-config.mjs](deploy/migrations/prepare-console-config.mjs) | 安装器离线调用，执行前快照配置与数据 |
| 迁移原生 Agent 配置 | [deploy/migrations/migrate-native-agent.mjs](deploy/migrations/migrate-native-agent.mjs) | 安装器离线调用 |
| 验证部署配置 | [deploy/validation/](deploy/validation/) | 安装和部署验证调用；TTS 环境检查接受 `<env-file>` |
| 加载环境并启动 Koishi | [runtime/koishi/run-koishi-with-env.sh](runtime/koishi/run-koishi-with-env.sh) | `pnpm start`；生产 systemd 调用 |
| 启动 LLBot | [runtime/llbot/run-llbot-host.sh](runtime/llbot/run-llbot-host.sh) | 生产 systemd 调用 |
| PMHQ 容器启动与登录网络准备 | [runtime/pmhq/](runtime/pmhq/) | 生产 systemd 调用 |
| 检查主机服务健康 | [runtime/verify-qqbot-host-runtime.sh](runtime/verify-qqbot-host-runtime.sh) | 部署验收和登录恢复调用 |
| 验证最小 Koishi 启动 | [probes/smoke-koishi-start.sh](probes/smoke-koishi-start.sh) | `pnpm smoke:start` |
| 完整聊天链路探针 | [probes/probe-local-bot.sh](probes/probe-local-bot.sh) | 先看 `--help`；隔离身份、拦截发送、清理会话 |
| 探针状态清理 | [probes/cleanup-probe-chat-state.sh](probes/cleanup-probe-chat-state.sh) | 探针按所有权日志调用 |
| 单轮模型探针 | [probes/probe-direct-model.sh](probes/probe-direct-model.sh) | 先看 `--help`；通过运行进程的 inspector 调用模型 |
| 批量聊天验收 | [probes/smoke-chat-replies.sh](probes/smoke-chat-replies.sh) | `pnpm smoke:chat` |
| QQ 登录恢复 | [maintenance/server-recover-qq-login.sh](maintenance/server-recover-qq-login.sh) | 服务器上执行 `prepare` / `restore`，见部署说明 |
| 同步表情素材 | [maintenance/stickers-sync.mjs](maintenance/stickers-sync.mjs) | `pnpm stickers:sync` |
| 准备语音模型与上游代码 | [maintenance/setup-voice-tts-local-runtime.sh](maintenance/setup-voice-tts-local-runtime.sh) | `--help` 指定三个素材来源目录 |
| 启动语音网关 | [runtime/voice-tts/run-voice-tts-local.sh](runtime/voice-tts/run-voice-tts-local.sh) | 读取 `config/voice-tts.local.env` 或显式环境文件 |
| 发布 Tailnet 语音入口 | [maintenance/publish-voice-tts-tailnet.sh](maintenance/publish-voice-tts-tailnet.sh) | 读取专用 Tailnet 配置 |

探针调用真实模型，可能产生模型用量。新增脚本应有可复用的操作目的、明确输入和清理责任。单次排障代码与输出放入 `.runtime/tmp/`，结束后清理；已由正式入口接管的脚本与专属测试一起删除。
