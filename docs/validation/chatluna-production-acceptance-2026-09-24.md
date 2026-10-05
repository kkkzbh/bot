# ChatLuna 官方包生产部署验收

2026-09-24，生产服务器 `km6` 已部署 QQBot 提交 `b9a73207febabc7a2bad231ebcebfbaf64ee5b84`。部署清单位于 `/opt/qqbot/app/build-manifest.json`。

ChatLuna 使用锁定的官方 npm 包，部署不读取相邻 ChatLuna 源码仓库，也不修改安装后的包。QQBot 继续维护自身的 QQ 发送、业务工具、配置管理及部署适配。

| 官方包 | 版本 |
| --- | --- |
| koishi-plugin-chatluna | 1.4.0 |
| koishi-plugin-chatluna-agent | 1.0.45 |
| koishi-plugin-chatluna-openai-like-adapter | 1.4.1 |
| koishi-plugin-chatluna-plugin-common | 1.4.0 |
| koishi-plugin-chatluna-storage-service | 1.0.7 |
| koishi-plugin-chatluna-multimodal-service | 1.4.0 |

## 验证结果

部署命令：`deploy/deploy.sh km6`。干净 HEAD 构建目录中的类型检查、113 个测试文件 / 1,357 项测试及 `pnpm build` 全部通过。生产部署事务完成，管理端、Koishi、LLBot、PMHQ 和 Open Terminal 服务均为 active。

生产模型使用配置修订 12 的 `main.chat`：`gpt-5.6-luna-native`，Responses 接口，low reasoning。日常聊天和连续对话通过生产 Koishi 的 `scripts/probe-local-bot.sh` 验证，使用隔离会话和临时群身份；这些输入由探针注入，发送在该会话内被截获，未向真实群批量发送测试内容。

| 场景 | 实际结果 |
| --- | --- |
| 日常聊天：排练很累，又被催作业 | 回复“先歇一会儿吧，作业的事等缓过来再处理。今天已经够辛苦了。”；无内部 JSON 或协议文本 |
| 连续对话：约定计划名和练习内容，再追问 | 回复“叫‘蓝莓星期五’，明天先练左手。”；两轮使用同一隔离会话 |
| 工作区任务：Python 计算 1 至 100 的平方和，写入文件并读回 | 模型完成任务；独立进入任务容器核验文件内容为 `338350` |
| 持久化 | 最终完整部署重启任务容器后，文件内容仍为 `338350` |
| 正式发布后的新对话 | 回复“那就好好休息吧，今天已经做得够多了。”；实际对话 ID 与探针拥有的会话 ID 一致 |
| 真实 QQ 发送 | 向专用测试群 `829573670` 发送一条标记为上线验收的消息；OneBot 返回消息 ID `-456451096`，通过 `get_msg` 回读确认内容一致 |

真实 QQ 发送测试与隔离对话测试分别执行。本轮没有模拟真人手机端与机器人互发消息，也没有把 OneBot 回执等同于真人已读。

任务文件、临时会话、绑定、诊断文件已清理，Node Inspector 已关闭。PMHQ PID 全程保持 `2484`，没有重启 QQ 登录进程。

## 实测修复

- 历史发送恢复改用 ChatLuna 的原生历史类，不再依赖尚未初始化的聊天实例；保持重复恢复幂等。
- 首次写入补充上下文前，通过公开接口初始化原生聊天链。
- 异步预设加载完成后，使用 Koishi 服务注册接口通知管理端等依赖方。
- 模型 OAuth 状态迁入 `shared/model-auth`，让原子保存拥有正确目录权限；部署恢复流程保留所需写权限，迁移纳入事务备份。
- 统一普通文字回复与结构化提交工具的说明，消除相互矛盾的提示。
- 探针在原生预设别名解析之后指定隔离会话，并验证实际会话归属。

74 条指向已删除模型配置的旧会话引用已迁移到当前主模型，消息历史保留。迁移前数据库备份为 `/opt/qqbot/backup/native-model-references-20260924T014341.db`。

## 未通过或未覆盖的项目

- 语音服务 `/healthz` 请求出现 `ECONNRESET`；本轮没有通过语音生成和发送验收。
- 管理端模型上下文实况没有生成；原生调用与现有追踪功能仍需进一步接通。
- 图片、PDF、多模态文件发送、群聊自然参与策略及其他业务插件没有在本轮逐项验收。

这些限制不计入已通过的文字对话、连续对话、共享容器任务和 QQ 发送结果。
