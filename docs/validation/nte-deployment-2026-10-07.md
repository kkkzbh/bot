# 异环生产部署验收

日期：2026-10-07（UTC+8）。部署目标为 `km6`，运行版本为 `0105f0feda822d540aa4776e1ff4fc20c8cc2f8e`。

## 部署结果

通过 `scripts/deploy/deploy.sh km6` 发布提交快照。部署包执行类型检查、209 个测试文件中的 1591 项测试及完整构建，全部通过；管理端另执行 `pnpm admin:typecheck`。安装器完成配置迁移、运行目录权限、应用切换、完整健康检查和事务清理。

异环插件与七张持久化表已加载。公开绑定来源为 `https://nte.kkkzbh.cn`；账号密钥位于 `/opt/qqbot/shared/nte/credential-kek.key`，属主 `qqbot:qqbot`、权限 `0600`。公开缓存位于 `/opt/qqbot/data/nte-cache`。

QQ 登录进程在部署前后保持同一 PID `2618`，启动时间保持 2026-10-05 19:16:57（UTC+8）。PMHQ、LLBot、Koishi、共享任务容器、语音服务、向量服务和三个公网 Tunnel 的部署验收通过。部署事务已完成，应用目标与管理服务已启用自动启动。

## Cloudflare 入口

- DNS：`nte.kkkzbh.cn` 为代理 CNAME，指向异环专用 Tunnel。
- Tunnel：`qqbot-nte`，ID `2d0c9ea6-08b3-4d47-91bf-3489efe31b3c`，远程管理配置。
- 路由：只允许该主机的 `^/nte/bind(/api/(state|sms|login|select))?$` 转发到 `http://127.0.0.1:5140`；其余请求返回 404。
- 服务：`cloudflared-qqbot-nte.service` 使用 `/etc/cloudflared/qqbot-nte.token`，令牌属主 `root:root`、权限 `0600`。由仓库生成 systemd 配置，随 `qqbot.target` 启停，纳入部署快照与健康检查。
- Cloudflare 验收状态：`healthy`，4 条连接。

HTTPS 实际请求结果：

| 请求 | 结果 |
| --- | --- |
| `/nte/bind`，未提供令牌 | 400，提示从 QQ 获取绑定链接，`Cache-Control: no-store` |
| `/nte/bind/api/state`，未提供令牌 | 400，返回应用 JSON 错误 |
| `/`、`/koishi-console/`、`/api/admin/v1/application`、`/genshin/bind` | 均为 404 |
| 跨来源 POST `/nte/bind/api/sms` | 403，提交未进入短信发送流程 |

## 浏览器与使用入口

真实 Chrome 检查了生产控制台首页和运维页面，均显示“异环公网连接”运行正常，全部 9 个被管理组件正常。插件默认开放私聊，用户发送“异环”查看菜单，发送“异环绑定”取得一次性链接。直接打开无令牌的绑定地址会被拒绝。

本次未使用真实账号发送短信、登录或签到，也未向 QQ 群投递测试消息。真实账号联调范围延续[实现验证记录](nte-implementation-2026-10-07.md)；服务上线与公网可达性已在本次完成验证。

本地证据保存在 `.runtime/nte-deploy/`：`deploy.log`、`public-checks.json`、`typecheck.log`、`admin-typecheck.log`、`targeted.log`、`build.log`、`production-services.png`。令牌未写入仓库或用户可见输出。
