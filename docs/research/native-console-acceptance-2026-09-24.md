# 原生控制台管理验收

日期：2026-09-24。生产环境：km6。运行版本：`fdd35ef`。

## 管理入口与职责

管理域名根路径跳转到 `/koishi-console/`。独立管理 SPA 的入口、路由、静态资源服务和 PWA 图标已移除。

- Koishi Config、Status、Logger：插件配置、机器人状态和运行日志。
- 官方 ChatLuna Agent：工具、MCP、技能、执行环境、子代理、定时任务。
- QQBot Console 扩展：模型连接、上下文、群聊总结、自然触发、运行参数、语音网关与服务运维。共享原生导航和路由。
- 26 个本地插件以标准 `@qqbot/koishi-plugin-*` 包注册，原生 Config 可以发现其已有 Schema；无需改动 Koishi 或 ChatLuna。
- 环境参数使用原生 `k-form`，通过现有参数校验与持久化接口保存。原生 Config 中填写的显式值优先于环境变量表达式。

## 服务器与浏览器验收

使用 SSH 转发到生产管理端，在真实浏览器操作：

1. 根路径跳转到原生 Console，原生插件树和机器人状态加载正常。
2. 自定义防撤回插件能在原生插件配置页显示已有 Schema。
3. 原生 Status 的 `tickInterval` 从 5000 保存为 6000，服务器 YAML 确认写入正确分组。
4. 重新部署后，服务器 YAML 和浏览器均显示 6000，无重复插件实例配置；随后通过原生表单恢复为 5000。
5. 模型连接、上下文、自然触发、语音网关、运维及运行参数页面正常加载。
6. 运行参数显示中文标签；把语音单段字数上限从 80 保存为 81，刷新后仍为 81；随后保存回 80，服务器持久化文件确认恢复。通过“应用配置”执行恢复后的应用流程。
7. 官方 Agent 页面加载 MCP 管理功能。

验收修复了两项实际接入问题：原生 Console 资源必须从插件包提供；业务分组 ID 必须避开 Koishi 内部使用的 `entry`。部署迁移保留原配置值、插件禁用状态和用户调整后的分组。

## 自动检查

- `pnpm admin:typecheck`：通过。
- `pnpm build`（内部包含 `pnpm admin:build` 和后端类型检查）：通过。
- `pnpm test`：本地工作区通过；正式部署额外在提交版本的干净副本运行类型检查、完整测试和构建，112 个测试文件、1300 项测试通过。
- 部署：`deploy/deploy.sh km6`，包含生产服务、HTTP、任务容器及 OneBot WebSocket 健康检查。
- 针对性检查：`pnpm exec vitest run --config config/vitest.config.ts tests/native-console-config.test.js tests/runtime-startup-contract.test.ts`，覆盖配置迁移、跨部署保留、构建发布与产物启动契约。

## 运行边界

原生 Console 依赖 Koishi 运行。停止机器人后通过 SSH/systemctl 或独立控制服务的已认证生命周期 API 恢复。独立控制服务继续提供生命周期控制和日志接口。

插件普通配置归原生 Config；模型认证、上下文等领域数据继续由对应插件维护持久化文件与接口。官方 Agent 使用其原生管理页。本次管理迁移没有修改 ChatLuna 上游源码，也没有额外接管对话或定时任务执行链路。

生产 Koishi、控制服务、LLBot 和 Open Terminal 均通过部署健康检查。PMHQ 主进程 PID 2484 在部署前后保持一致。

本次验证聚焦管理迁移与生产启动健康；没有新增向真实 QQ 群发送的对话测试。
