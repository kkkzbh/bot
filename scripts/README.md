# 脚本入口

生产完整栈在 `km6` 上运行。本地用于构建和测试；涉及运行中机器人进程的探针应在目标运行主机执行。部署入口为 `deploy/deploy.sh km6`。

| 用途 | 入口 | 使用方式或调用方 |
| --- | --- | --- |
| 构建运行产物 | `build-runtime.sh` | `pnpm build` |
| 验证运行产物 | `verify-runtime-artifacts.mjs` | `pnpm runtime:check`；构建、启动和部署调用 |
| 迁移原生 Agent 配置 | `migrate-native-agent.mjs <config.json>` | 部署安装器离线调用，执行前备份配置 |
| 保留并迁移插件配置 | `prepare-console-config.mjs <previous.yml> <next.yml> [base.env] [override.env]` | 部署安装器离线调用；内部使用 `migrate-plugin-settings.mjs` 将数值、开关和行为参数转换为插件配置 |
| 验证最小 Koishi 启动 | `smoke-koishi-start.sh` | `pnpm smoke:start` |
| 加载环境并启动 Koishi | `run-koishi-with-env.sh` | package.json 启动入口 |
| 启动 LLBot | `run-llbot-host.sh` | 生产 systemd 调用 |
| 等待登录网络就绪 | `wait-pmhq-login-network.sh` | 生产 systemd 调用 |
| 检查服务健康 | `verify-qqbot-host-runtime.sh` | 部署验证和登录恢复调用 |
| QQ 登录恢复 | `server-recover-qq-login.sh` | 在服务器执行 `prepare` / `restore`，见部署说明 |
| 验证管理端 Origin | `validate-admin-config.mjs` | 安装和部署验证调用 |
| 验证服务器 TTS 地址与密钥 | `validate-server-voice-env.mjs <env-file>` | 离线检查部署凭据；语音开关由回复插件在启动时校验 |
| 完整聊天链路探针 | `probe-local-bot.sh` | 先看 `--help`；隔离身份、拦截发送、清理会话 |
| 探针状态清理 | `cleanup-probe-chat-state.sh` | 探针按所有权日志调用 |
| 单轮模型探针 | `probe-direct-model.sh` | 先看 `--help`；通过运行进程的 inspector 调用模型 |
| 批量聊天验收 | `smoke-chat-replies.sh` | `pnpm smoke:chat` |
| 同步表情素材 | `stickers-sync.mjs` | `pnpm stickers:sync` |
| 准备语音模型与上游代码 | `setup-voice-tts-local-runtime.sh` | `--help` 指定三个素材来源目录 |
| 启动本地语音网关 | `run-voice-tts-local.sh` | 读取 `config/voice-tts.local.env` |
| 发布 Tailnet 语音入口 | `publish-voice-tts-tailnet.sh` | 读取专用 Tailnet 配置 |

`lib/` 保存内部实现、共享函数和探针用例，不作为日常命令入口。探针调用真实模型，可能产生模型用量。

新增脚本应有可复用的操作目的、明确输入和清理责任。单次排障代码与输出放入 `.runtime/tmp/`，结束后清理；已由正式入口接管的脚本与专属测试一起删除。
