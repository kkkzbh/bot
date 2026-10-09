# 河北大学接入

QQBot 的河北大学连接模块提供主账号 WebVPN 登录与保活、经过认证的回环代理、教务事务队列、教务与学工浏览器入口，以及短信接收和同步。

- `main.mjs` 管理 WebVPN、CAS、代理与访问入口；`public/` 提供短信验证页。
- `academic-coordinator.mjs` 独占教务事务，`shared-academic.mjs` 根据每个用户的 CAS 会话切换并核验学号。
- `sms-hub.mjs` 持久接收短信，只将新鲜的 WebVPN 验证码提交到当前待验证请求。
- `sms-sync.mjs` 将服务器消息同步到本机 KDE 短信面板。
- `provision.mjs` 通过一次性受保护入口配置主 WebVPN 凭据。

QQBot 教务插件拥有用户凭据和独立 CAS 会话；本模块拥有共享 WebVPN 与教务通道。运行依赖由仓库根目录的 `package.json` 和 `pnpm-lock.yaml` 管理，测试由 `pnpm test` 收集 `tests/services/hbu/`。

服务统一由 QQBot 的 systemd 生成器和部署事务管理，路径与凭据准备见[部署说明](../../scripts/deploy/README.md#河北大学连接与短信)。
