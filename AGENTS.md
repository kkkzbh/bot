# 智能体工作说明

## 运行与部署

- 生产环境仅运行在 `km6`（通过 `ssh km6` 访问）。本地 `knix` 工作区用于编辑、构建和测试，不要在本地启动 QQ/OneBot 完整栈。
- 通过 SSH 使用系统级 `systemctl` 和 `journalctl` 管理生产服务。部署路径、服务单元名称和恢复流程统一维护在 [部署说明](scripts/deploy/README.md) 中。
- 生产密钥保存在 `/opt/qqbot/shared/.env.server`。仓库根目录的 `.env.server` 用于首次部署；`.env.local` 用于本地开发测试。日志和用户可见输出中不得泄露密码、Cookie、令牌或会话数据。
- 保留 `scripts/deploy/systemd/render-systemd.mjs` 生成的、使用令牌文件的 Cloudflare Tunnel 配置。

## 河北大学系统接入

- 教务系统健康检查使用学号 `20231202051` 在生产环境中已有的绑定凭据。
- QQBot 河北大学接入模块（`services/hbu`）托管的账号必须通过其经过认证的本机回环代理访问；不要为该账号创建第二个 WebVPN 会话。

## 实现与验证

- 保留不同错误的具体原因。有相关信息时，报告失败操作、所处阶段、上游 HTTP 状态和提供方错误码；在服务日志和持久化失败状态中保留详细且经过脱敏的诊断信息。
- 修改运行时后端代码、共享运行时类型、管理端 API 契约或 `koishi.yml` 使用的托管环境变量后，执行 `pnpm build`。仅修改管理端前端时，执行 `pnpm admin:typecheck` 和 `pnpm admin:build`。
- 每次前端修改后，通过真实浏览器交互验证受影响的界面。管理界面只呈现必要信息，省略重复的辅助说明、内部键名和元数据。
- 添加或修改测试时，遵循 [测试政策](docs/development/testing-policy.md)。
