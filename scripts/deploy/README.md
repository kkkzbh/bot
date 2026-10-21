# QQBot 生产部署

生产环境运行在 `km6`，只维护一套 PMHQ、LLBot 和 Koishi 完整栈。

## 目录布局

```text
/opt/qqbot/
  app/        当前应用实例，每次部署替换
  data/       运行数据，跨部署保留
  shared/     环境文件与密钥，跨部署保留
  backup/     最近两次部署历史，以及事务恢复材料
  incoming/   上传目录，部署后清理
  .staging/   安装事务目录，部署后清理
```

`app` 保存打包后的 `qqbot` 目录；官方 ChatLuna npm 包按锁文件安装。`data` 保存数据库、QQ 登录状态、LLBot 运行状态、ChatLuna 存储、运行中的上下文与角色预设、表情素材和缓存。`shared` 保存 `.env.server` 与生成的 `.env.runtime`。

部署替换 `/opt/qqbot/app`，清理 `/opt/qqbot/incoming` 和 `/opt/qqbot/.staging`，轮换 `/opt/qqbot/backup`；`/opt/qqbot/data` 和 `/opt/qqbot/shared` 保持持久化。

除当前运行版本外，部署历史固定保留**最近两个应用版本**。部署验收通过或离线失败成功恢复后，安装器保留最新两个含有旧应用的 `deploy-<UTC timestamp>-<pid>` 目录，删除更早的历史和已完成的临时恢复目录。顺序由事务时间确定。

历史清理在部署锁内、持久事务记录删除后执行。中断的事务、启动后验收失败或显式 `keep-stopped` 安装会保留恢复材料，直到问题处理完成。清理失败会报告错误，已完成的部署保持有效。`backup/` 由部署事务独占，临时手工备份应放在其他位置。删除前会拒绝符号链接形式的备份根目录和删除目标内的挂载点。

PMHQ 的监督进程以 `data/pmhq` 为工作目录，避免在部署后继续引用已移入历史的应用目录。镜像启动脚本没有信号处理器，因此 PMHQ 通过 `scripts/runtime/pmhq/pmhq-entrypoint.sh` 启动；每次启动前将其复制到 `data/pmhq/entrypoint.sh`，由 Podman 的初始化进程管理。停止时向 QQ 发送 SIGTERM，最多等待 30 秒，超时后 Podman 终止容器。部署期间保持 PMHQ 运行，单元变更在下一次 `systemctl restart qqbot-pmhq` 时生效。

## 首次服务器配置

首次部署前创建本地服务器环境文件：

```bash
cp config/.env.server.example .env.server
```

在 `.env.server` 填写真实服务器配置。`scripts/deploy/deploy.sh` 创建远端 `/opt/qqbot` 目录；远端环境文件尚不存在时，将本地文件安装到 `/opt/qqbot/shared/.env.server`。已有服务器环境文件会保留。

部署前填写原生控制台实际使用的浏览器来源：

```dotenv
QQBOT_ADMIN_ORIGIN=https://admin.example.com
QQBOT_ADMIN_SSH_ORIGIN=http://127.0.0.1:5140
```

`QQBOT_ADMIN_ORIGIN` 必须与 Tailnet 浏览器来源完全一致；`QQBOT_ADMIN_SSH_ORIGIN` 必须匹配 SSH 本地转发产生的浏览器来源。两个值都不能包含路径，安装器会在替换应用前校验。管理进程监听 `127.0.0.1:5140`，Koishi 监听 `127.0.0.1:5141`；Tailscale Serve 和 SSH 本地转发使用 5140 端口。

管理端在提供控制台与 API 前先认证传输来源。SSH 来源只允许通过回环连接访问；其他浏览器来源必须经过 Tailscale Serve，并带有 `Tailscale-User-Login` 身份头。Host 与 Origin 分别保护路由访问和变更请求。

控制台挂载于 `/koishi-console`，WebSocket 接口位于 `/koishi-console/status`。HTTP 与 WebSocket 使用相同的 Host、回环传输和 Tailscale 身份校验。公开 Cloudflare 绑定域名无法访问控制台的终端、文件或 MCP 配置能力。

部署河北大学教务公开绑定页前，将 Cloudflare Tunnel 令牌安装到服务器：

```bash
cloudflared tunnel token qqbot-hbu-jw | ssh km6 'install -d -m 700 /etc/cloudflared && umask 177 && cat > /etc/cloudflared/qqbot-hbu-jw.token'
```

每个已绑定的 QQ 身份拥有独立加密的 CAS 会话。在控制台将教务插件的 `casSessionTtlMs` 设为 `259200000`，可复用会话最多三天；提供方可能提前使其失效。

安装原神绑定页的 Cloudflare Tunnel 令牌：

```bash
cloudflared tunnel token qqbot-genshin | ssh km6 'install -d -m 700 /etc/cloudflared && umask 177 && cat > /etc/cloudflared/qqbot-genshin.token'
```

安装异环绑定页的 Cloudflare Tunnel 令牌：

```bash
cloudflared tunnel token qqbot-nte | ssh km6 'install -d -m 700 /etc/cloudflared && umask 177 && cat > /etc/cloudflared/qqbot-nte.token'
```

异环公开来源为 `https://nte.kkkzbh.cn`，通过名为 `qqbot-nte` 的远程管理 Tunnel 转发到 `http://127.0.0.1:5140`。Cloudflare DNS 使用代理 CNAME 指向对应的 `<tunnel-id>.cfargotunnel.com`。Tunnel 的首条 ingress 仅匹配该域名与 `^/nte/bind(/api/(state|sms|login|select))?$`，最后一条返回 `http_status:404`。绑定页凭据仍由应用校验；管理界面、其他业务路径和 WebSocket 不在公开路由中。

## 部署流程

从本地工作区执行：

```bash
cd ~/code/qqbot
scripts/deploy/deploy.sh km6
```

本地脚本先删除远端残留的 `/opt/qqbot/incoming/qqbot.tar.gz.upload`，再比较当前 `qqbot` 提交 SHA 与 `/opt/qqbot/app/build-manifest.json`。服务器已经运行相同提交时直接退出，跳过类型检查、测试、构建、上传与安装。设置 `QQBOT_FORCE_DEPLOY=1` 可强制完整部署。

应用始终从当前 `HEAD` 提交构建和打包。提交快照使用自身的锁文件执行 `pnpm install --frozen-lockfile`；本地未提交的改动保留在工作区，不进入部署产物。临时快照放在 `.runtime/tmp/deploy/<run-id>`，部署命令退出后清理。

完整部署依次执行类型检查、测试和构建，将 `qqbot` 与 npm 锁文件打包为一个压缩包，上传后由服务器安装器替换当前实例。LLBot 发布压缩包缓存在本地 `.runtime/tmp/deploy-cache`。

部署接受模型配置 V4 和当前版本的上下文、角色文档，安装前应完成初始化与校验。自然触发设置归属 `koishi.yml` 中的原生插件配置。

安装器在离线修改前禁用 `qqbot.target` 并持久化部署事务，将应用与运行数据一并快照。启动前失败会恢复快照；启动后失败会保留新数据，后续通过修复新版本恢复运行。验收成功后重新启用目标并清除事务记录。

部署入口为 `deploy.sh`、`installer.sh` 和 `verify.sh`。`lib/` 管理部署事务、备份保留、运行目录权限和构建清单；`migrations/` 管理配置升级；`systemd/` 生成服务与控制权限；`provision/` 准备依赖服务；`validation/` 校验部署配置。

部署包包含 `installer.sh`、`lib/deployment-transaction.sh` 和 `lib/runtime-ownership.sh`，上传后以相同相对目录结构解压到 `.staging/`。每个事务在修改应用前，将验收器、部署配置校验器和主机健康检查器保存到 `backup/deploy-<UTC timestamp>-<pid>/verifier/`。激活与离线恢复使用事务自带的工具，验收路径由事务确定。安装器在停止服务并完成快照后应用权限模块，先准备共享访问，再限制运行凭据与密钥文件权限；文件系统行为通过独立测试验证。

设置 `QQBOT_DEPLOY_MODE=upload-only` 可仅上传部署包；设置 `QQBOT_DEPLOY_ACTIVATION_MODE=keep-stopped` 可安装后保持目标停止。

## 服务与配置管理

安装器通过 `/etc/sudoers.d/qqbot-service-control` 授权 `qqbot` 使用 `/usr/bin/systemctl` 和 `/usr/bin/systemd-run` 执行免密码的系统服务操作。管理后端以 `sudo -n` 修改系统服务或安排延迟重启。

管理入口跳转到 `/koishi-console/`。Koishi 原生 Config、Status 和 Logger 提供插件配置与监控；ChatLuna Agent 管理工具、MCP、技能、计算环境、子代理和定时任务。QQBot 控制台扩展提供首页、模型认证、上下文预设，以及集中展示服务和运行事件的运维页。日志使用 Koishi 原生日志页，语音合成诊断位于回复插件的配置页。

管理插件前端源码位于 `src/plugins/management-console/client/`，控制台入口和样式构建到 `dist/plugins/management-console/client/`；控制台通过已安装的 `@qqbot/koishi-plugin-management-console` 包链接提供资源。

普通插件设置和自然触发使用原生配置页。`${{ env.NAME }}` 引用的部署密钥存于 `/opt/qqbot/shared/.env.server`，通过 SSH 编辑；配置页填写的显式值优先于这些表达式。模型、预设和智能体文档继续使用各自的持久化存储。

结构性配置变更通过 `scripts/deploy/migrations/` 中的显式迁移随部署执行，由 `prepare-console-config.mjs` 统一调用。生产配置完成某次迁移后，下一次发布删除该迁移及其测试；当前没有待执行的迁移。部署时若配置仍带有已退役迁移所处理的旧结构，部署停止并提示先部署仍含该迁移的版本：`group:entry` 分组、`./dist/plugins/` 形式的插件键和自然触发 `configPath` 对应 `3ac9466`，独立的自然触发设置插件 `@qqbot/natural-trigger-config` 对应 `2a2dd54`。`data/natural-trigger.json` 是早期自然触发设置的副本，运行时已不读取。

异环插件由运维配置持有，部署保留其别名、启停状态和群过滤器。安装器为 `NTE_CREDENTIAL_KEK_PATH` 准备持久路径和权限；`NTE_PUBLIC_BASE_URL` 需设置为允许 `/nte/bind` 及其 `/api/*` 的 HTTPS 来源。域名和远程 Tunnel ingress 按首次配置步骤准备；安装器生成使用令牌文件的异环 systemd 单元，纳入应用生命周期、部署快照恢复与健康检查。功能配置和账号联调边界见[异环说明](../../docs/features/nte.md)。

自然触发的设置与监听合并为一个插件 `@qqbot/triggers-group-natural`。升级时，原 `@qqbot/natural-trigger-config` 条目保留别名、位置和全部设置并改用该插件，原监听条目删除；合并后的启用状态沿用原监听条目，监听条目已禁用或不存在时合并条目为禁用。监听条目自带非元数据设置时部署停止。回复插件把该插件提供的设置视为可选：插件禁用时，未提及机器人的群语音不进入转写，其余回复功能不受影响。

插件开关、白名单、语言、定时规则、路由路径和数值使用 `koishi.yml` 中的显式值，默认值由插件 Schema 定义。通过原生配置页修改这些设置；环境变量用于密钥、服务端点、监听参数、存储位置和宿主进程启动配置。

回复插件拥有语音开关与语言设置；功能策略插件拥有 `realtimeMessageEnabled` 和 `replyInterruptEnabled`。首次安装默认关闭语音。启用输入前准备本机 CPU ASR 服务，启用输出前准备本机 CPU TTS 服务。语音语言同时决定模型生成的语音文本和合成时的朗读语言。离线语音环境校验器检查端点凭据，回复插件在启动时检查启用条件。

升级时，安装器按启动覆盖规则依次读取 `.env.server` 和 `.env.runtime`，将管理员 YAML 中可识别的插件环境表达式转换为生效值。显式覆盖、别名、禁用状态与分组保留；功能策略开关仅在插件配置缺失时从旧环境初始化，已有语音开关保持原值。不受支持的表达式或无效数字在启动前使安装停止。转换可重复执行；成功升级后，已迁移的环境键失去对这些设置的控制作用，可从共享环境文件删除。部署快照保留旧配置。

本地插件是 `@qqbot/koishi-plugin-*` 链接包，清单随运行时构建生成。YAML 使用 `@qqbot/*` 引用，使原生包扫描器能够发现 Schema。`group:qqbot` 与加载器保留的 `entry` 作用域各自独立；部署会显式迁移旧的相对插件路径和分组 ID，同时保留管理员配置值。

模板按用途分组，并通过 `$label` 标注分组和插件。连接、控制台、运行策略与校园账号底座位于折叠的“系统底座”组，在所服务的功能组之前加载。群聊总结使用 QQ 命令和原生插件设置。部署时，`group:qqbot` 下的平铺配置树按模板一次性分组，保留别名、禁用状态和值；每次部署补齐缺失标签。采用模板后，管理员自行调整的分组和标签保持有效。

控制台对 `koishi.yml` 的编辑跨重启和部署保留。安装器首次采用已启用控制台的模板，此后将当前应用中由管理员维护的 YAML 带入新应用。新的结构性插件变更需要显式配置迁移，部署快照包含此 YAML。

功能命令使用 Koishi 原生指令。安装器将旧 `allowedGroups` 转成插件 `$filter`，允许私聊与所列群聊；群聊总结的空列表继续覆盖所有群。迁移删除退役的 `naturalTriggerEnabled` 和 `naturalTriggerGroups`，并设置根配置 `prefix: []`，使群命令需要提及机器人。插件同时具有 `allowedGroups` 与 `$filter` 时，安装停止并要求先统一配置。原生加载器通过原子重命名保存配置，因此应用目录对 `qqbot` 可写，配置文件权限保持 `0600`。

### 配置热重载

控制台保存设置后重新配置对应插件，Koishi 继续运行。锁定的 `@koishijs/loader@4.6.11` 补丁位于 `patches/`，使叶插件更新与初次加载一样先解析表达式。分组保留子插件表达式，YAML 保留原始表达式，避免写入解析后的密钥。使用仓库固定的 pnpm 与锁文件安装，以应用补丁。升级加载器时，在删除或调整补丁前，针对新版本运行 `tests/config/koishi-reload.test.ts`。

回复、模型守卫、表情、附件和原生功能对话将 ChatLuna 中间件注册到所属插件上下文。卸载时先释放旧处理器，再由新实例注册。无效语音地址在配置阶段明确失败，错误日志省略配置值。

学习通停止接单和计时器，在检查点中断学习执行，并等待已接收请求与账号操作结束；新实例随后恢复持久任务。被取消的中间重载实例无法启动工作进程。在途上游请求可能延迟交接，直到请求完成或超时；待处理账号命令收到重试提示。

这些保证适用于现有数据库和基础服务保持运行时的配置更新。共享环境文件、应用代码、数据库驱动或传输服务的修改通过服务重启与部署流程生效；其他插件的在途工作需要各自验证生命周期。

运维扩展提供启动、停止和重启操作，内部组件状态放在折叠区域。

`qqbot-control.service` 管理反向代理、应用生命周期 API 与脱敏日志访问。它独立随系统启动，QQBot 停止后仍可访问。控制台页面需要 Koishi 运行；停止后可通过 SSH/systemctl 或已认证生命周期 API 恢复。运行时管理 API 和公开功能页面转发到 Koishi 的 5141 端口，Koishi 停止时这些接口不可用。公开 Tunnel 域名和令牌文件继续使用现有配置。

应用操作范围：

| 操作 | 组件 |
| --- | --- |
| 启动 | PMHQ、LLBot、Koishi、已配置的 CPU ASR/TTS、三个公开 Tunnel |
| 停止 | PMHQ、LLBot、Koishi、已配置的 CPU ASR/TTS、三个公开 Tunnel |
| 重启 | LLBot、Koishi、已配置的 CPU ASR/TTS 和三个 Tunnel；PMHQ 中的 QQ 登录进程保持运行 |

应用控制器汇总全部组件状态。目标已启动但组件停止或失败时，整体标为降级；并发生命周期操作，以及未完成部署事务期间的操作，都会被拒绝。

systemd 保留各进程的维护边界：

```text
qqbot-control.service       管理入口，独立于 qqbot.target
qqbot-pmhq.service          QQ 客户端，由 Quadlet 管理
qqbot.target
  qqbot-llbot.service       OneBot 接口
  qqbot-koishi.service      机器人、AI 与功能运行时
  qqbot-voice-tts.service   CPU 语音合成，shared/.env.voice-tts 存在时启用
  qqbot-voice-asr.service   CPU 语音识别，shared/.env.voice-asr 存在时启用
  cloudflared-qqbot-hbu-jw.service
  cloudflared-qqbot-genshin.service
  cloudflared-qqbot-nte.service
```

`qqbot.target` 是内部应用进程组，单独停止它会保留 PMHQ；管理页的停止操作包含 PMHQ。维护重启 LLBot 时 Koishi 保持运行。河北大学接入由 `qqbot-hbu-webvpn`、`qqbot-sms-hub` 和 `cloudflared-qqbot-sms` 提供，均属于 `qqbot.target`，随 QQBot 启停与部署。

Quadlet 统一管理 PMHQ 生命周期。健康检查在 `/health` 成功后通知 systemd 就绪，检查失败时终止容器并由 systemd 重启。专用 `/opt/qqbot/shared/.env.pmhq` 只保存 PMHQ 容器环境值，部署时以 `0600` 权限重新生成。PMHQ 的启动由 Quadlet 负责，Podman 全局重启策略助手不接管它。

普通部署、代码更新和机器人重启期间应保持 PMHQ 运行。它保存 QQ 桌面客户端设备档案，重启或重建可能导致 QQ 将服务器识别为新设备。常规运行恢复重启 LLBot 和 Koishi 即可。部署保留 `/opt/qqbot/data/pmhq/QQ` 及正在运行的 PMHQ 服务。

## 运维操作

```bash
ssh km6 'systemctl status qqbot-control.service qqbot.target qqbot-pmhq.service qqbot-llbot.service qqbot-koishi.service cloudflared-qqbot-hbu-jw.service cloudflared-qqbot-genshin.service cloudflared-qqbot-nte.service --no-pager'
ssh km6 'journalctl -u qqbot-koishi.service -f'
ssh km6 'journalctl -u cloudflared-qqbot-hbu-jw.service -f'
ssh km6 'journalctl -u cloudflared-qqbot-genshin.service -f'
ssh km6 'journalctl -u cloudflared-qqbot-nte.service -f'
ssh km6 'systemctl restart qqbot-llbot.service qqbot-koishi.service'
ssh km6 'systemctl restart qqbot.target'
ssh km6 'systemctl stop qqbot.target qqbot-pmhq.service'
ssh km6 'bash /opt/qqbot/app/qqbot/scripts/deploy/verify.sh full'
```

`systemctl restart qqbot-pmhq.service` 用于明确的 QQ 登录恢复。`scripts/maintenance/server-recover-qq-login.sh` 暂时修改 PMHQ 专用环境，重启 PMHQ；人工恢复完成后还原快速登录值。

## CPU 语音合成

生产语音输出在 km6 运行。回复插件调用 `http://127.0.0.1:5162/synthesize`，认证网关串行请求位于 `127.0.0.1:9880` 的 GPT-SoVITS。两个端点都监听回环地址。

- 网关、推理启动入口、就绪检查与依赖清单：`services/voice-tts/`。
- 模型与小祥白色、黑色风格参考音频：`/opt/qqbot/data/voice/tts-local`。
- 持久化 Python 环境、推理源码、语言资源与生成的模型配置：`/opt/qqbot/data/voice/tts-runtime`。
- 网关私有配置：`/opt/qqbot/shared/.env.voice-tts`，属主为 `qqbot`，权限为 `0600`，使用 `config/voice-tts.server.example` 模板。
- 机器人端点和凭据：共享环境中的 `QQ_VOICE_TTS_BASE_URL=http://127.0.0.1:5162` 与 `QQ_VOICE_TTS_API_KEY`；密钥必须与网关的 `VOICE_TTS_API_KEY` 一致。

已验证的运行环境为 Python 3.12.12、torch/torchaudio 2.5.1+cpu、torchvision 0.20.1+cpu，以及 GPT-SoVITS 提交 `2d9193b0d3c0eae0c3a14d8c68a839f1bae157dc`。创建网关环境文件前先准备这些资源。运行环境保存在可替换应用目录之外，应用包拥有网关源码与启动脚本。

服务器模板采用 CPU FP32 和六个计算线程。回复插件在每次请求中传入 `voiceOutputLanguage`（zh、ja、en 或 auto）；在配置页修改语言或语音风格后直接生效。`VOICE_TTS_TEXT_LANG` 仅用于没有指定语言的请求。

桌面 QQ 的 `sound` TTS 面板通过 `/api/internal/qq-voice/v1/send` 发送中文语音，请求必须带 `language: zh` 和 `style: black | white`。面板启动时默认黑祥，可切换白祥；语言和声线由此次手动请求指定，机器人自动回复继续使用回复插件配置。网关限制每次最多 200 个字符，超限错误会在面板中显示具体上限。

`qqbot-voice-tts.service` 属于 `qqbot.target`，模型健康后才完成启动，失败后自动重启。进程组上限为 6 GiB，禁用交换空间，合成一次只处理一个请求；Koishi 在该服务之后启动。缺少 `.env.voice-tts` 时跳过这一可选服务，配置完成后纳入应用操作和运行日志。部署验收检查 CPU 模型就绪状态，服务单元随其他应用单元一并快照与恢复。

修改网关配置后重启 `qqbot-voice-tts.service`；修改机器人共享环境后重启 `qqbot-koishi.service`。语言、风格等插件设置通过控制台保存并热重载。在 km6 使用 `curl -fsS http://127.0.0.1:5162/healthz` 检查模型健康。

## CPU 语音识别

生产语音输入在 km6 运行。回复与附件插件调用 `http://127.0.0.1:5161/transcribe`，服务使用 SenseVoice-Small（int8、sherpa-onnx），监听回环地址。支持中文、英语、日语、韩语和粤语，并返回检测到的语言与情绪。

- 服务源码、就绪检查与依赖清单：`services/voice-asr/`。
- 持久化 Python 环境与模型：`/opt/qqbot/data/voice/asr-runtime`，包含 `venv` 和 `models/sense-voice-2024-07-17/{model.int8.onnx,tokens.txt}`。
- 服务私有配置：`/opt/qqbot/shared/.env.voice-asr`，属主为 `qqbot`，权限为 `0600`，使用 `config/voice-asr.server.example` 模板。
- 机器人端点与凭据：`QQ_VOICE_ASR_BASE_URL=http://127.0.0.1:5161` 与 `QQ_VOICE_ASR_API_KEY`，密钥与 `VOICE_ASR_API_KEY` 一致。

使用 TTS 运行环境的 Python 3.12 创建环境并安装 `services/voice-asr/requirements.txt`。模型来自 `csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17` 仓库；km6 使用 `HF_ENDPOINT=https://hf-mirror.com` 与 `HF_HUB_DISABLE_XET=1` 访问。

`qqbot-voice-asr.service` 属于 `qqbot.target`，等待模型加载后完成启动，内存上限为 1 GiB。现有测量中，3–7 秒片段约 0.1 秒完成识别，常驻内存约 400 MiB。服务健康后，在回复插件的配置页启用 `inputEnabled`。转写以 `（语音）` 为前缀进入本轮模型输入和历史。

## CPU 文本向量服务

记忆插件通过本地 llama.cpp 服务运行 Qwen3-Embedding-0.6B（Q8_0 GGUF）。`qqbot-embedding.service` 是 Quadlet 容器，仅在回环地址 `http://127.0.0.1:5163` 提供服务，限制为 4 个 CPU 和 1.5 GiB 内存。现有测量中，查询约 30 毫秒，含模型映射的内存约 1 GiB；向量为 1024 维并归一化。

- 固定镜像、模型地址和 SHA-256：`scripts/deploy/provision/embedding-runtime.json`。
- 模型文件：`/opt/qqbot/data/embedding/models/`，只读挂载。
- 凭据与端点：`/opt/qqbot/shared/.env.embedding`，包含 `LLAMA_API_KEY` 与 `QQBOT_EMBEDDING_BASE_URL`，权限为 `0600`；容器与 Koishi 都读取此文件。

安装器通过 `scripts/deploy/provision/provision-embedding.sh` 准备服务：凭据文件只创建一次，镜像缺失时拉取固定镜像，模型缺失或校验值不符时从 huggingface.co 下载。下载使用 `.env.server` 的代理变量；下载失败或校验不符会使部署停止。服务属于 `qqbot.target`，在 `/health` 成功后通知就绪，Koishi 随后启动；部署验收发送一次带认证的向量请求。

更换模型时更新清单并发布新版本。存储向量记录模型身份，记忆插件据此重新嵌入。

## 更新前检查

更新前先使用原安装器完成已有部署事务。新事务使用版本 2 的结构，保留应用与数据库快照恢复及运行数据归属检查。

## ChatLuna 与共享任务工作区

ChatLuna 使用固定的官方 npm 版本，通过 `pnpm install --frozen-lockfile` 安装。安装器将 `app/qqbot/data/chatluna` 链接到 `/opt/qqbot/data/chatluna`，智能体数据跨应用替换保留，无需自定义 ChatLuna 环境变量。

`qqbot-open-terminal.service` 由 Quadlet 管理共享任务容器，使用官方 `ghcr.io/open-webui/open-terminal` 镜像，仅监听 `127.0.0.1:18890`，将 `/home/user` 持久化到 `data/open-terminal`。内存、CPU 和进程上限由 `systemd/render-systemd.mjs` 声明。安装器创建 `shared/.env.open-terminal`，省略密钥输出；Koishi 与容器共同读取此文件。任务容器只挂载自己的任务数据，机器人数据与 Podman/Docker 管理套接字保持在宿主侧。

智能体使用原生 Open Terminal，原生宿主执行保持禁用。所有 QQ 群共享容器文件，关闭智能体会话后文件继续保留。早期的分群卷保持原样，需要的文件由管理员选择性迁入共享工作区。

首次拉取镜像可能较大。任务服务失败时，先检查 `systemctl status qqbot-open-terminal.service` 与日志，再启用工作区任务。该服务参与 `qqbot.target` 的启动、停止和重启。

## 定时任务

定时任务由官方 ChatLuna Agent Trigger 服务与控制台管理。模型运行宿主等待模型平台、预设与 QQ 连接就绪后启动官方 Agent 插件，避免到期任务与启动过程竞争。

新建对话任务使用 `execution.conversation.type: existing` 和当前原生会话 ID，保留该会话的历史与人设。任务执行和投递由 ChatLuna 负责，交互式 QQ 回复传输保留原生 Trigger 调用。任务显式选择来源会话模型，原生 `outputMode: koishi-element` 保留定时回复中的提及元素。

将原生 `trigger` 工具权限设为 0，允许普通用户管理自己的提醒。原生服务对权限低于 3 的用户检查所有权、主体和机器人/目的地；权限 3 保留给管理员。执行工具使用显式白名单，普通提醒无需执行工具。定时文件交付使用 `file_publish`。

旧自动化插件的待执行任务已迁入原生 Trigger，`automation_job`、`automation_job_run` 与 `automation_task` 表不再有待执行记录，作为历史记录保留在 SQLite 中；迁移脚本已随之删除。

验收覆盖对话创建、同一历史内执行、重启恢复、工具、所有权和 QQ 投递。周期提醒使用 `misfire: skip`；需要补执行一次的任务显式选择 `fire_once`。

## 河北大学连接与短信

源码位于 `services/hbu/`，运行入口位于 `scripts/runtime/hbu/`。教务插件通过经过认证的 `127.0.0.1:8789` 接入共享 WebVPN；每个学号保留独立 CAS 会话，查询通过全局事务队列切换并核验身份。

- `qqbot-hbu-webvpn.service`：管理 WebVPN 会话、教务与学工访问，数据保存在 `/opt/qqbot/data/hbu/webvpn/`。
- `qqbot-sms-hub.service`：持久接收 iPhone 短信并自动提交当前 WebVPN 验证码，数据库为 `/opt/qqbot/data/hbu/sms/messages.db`。
- `cloudflared-qqbot-sms.service`：只公开 `https://sms.kkkzbh.cn/ingest`，读取接口通过 Tailnet 的 10001 端口访问。
- `qqbot-hbu-provision.service`：按需配置 WebVPN 主账号；一次性令牌位于 `/run/qqbot-hbu-provision-token`。

部署前在 `/opt/qqbot/shared/hbu/` 准备 `hbu-webvpn.cred`、`hbu-webvpn-session-key.cred`、`hbu-webvpn-broker.cred`、`hbu-cas.cred`、`sms-hub.json` 和 `sms-tunnel.token`。目录为 root 所有、0700，文件为 0600；systemd credentials 向服务注入内容，密钥不会进入环境文件。加密凭据的 systemd 名称分别为 `hbu-webvpn`、`hbu-session-key`、`hbu-webvpn-broker` 和 `hbu-cas`。

`sms-hub.json` 包含独立的 `ingestToken`、`readToken`、回环 `agentOrigin` 与 `callbackUrl`。手机自动化 POST JSON `{"text":"短信正文"}` 到现有密钥地址，立即运行。WebVPN 验证短信按完整模板与发码时间匹配；CAS 短信提交到对应用户的 QQBot 验证流程。

knix 从本仓库安装同步服务：`bash scripts/runtime/hbu/install-sms-sync.sh`。本机配置为 `~/.config/hbu-sms-sync/config.json`，同步数据游标位于 `~/.local/state/hbu-sms-sync/state.json`。服务持续等待新消息，电脑重新连接后补同步到 KDE 短信面板。

管理入口为 `https://km6.tailc5664b.ts.net:10000/`，教务与学工入口分别为 8443 和 8444 端口。运行检查：`ssh km6 systemctl status qqbot-hbu-webvpn qqbot-sms-hub cloudflared-qqbot-sms`。
