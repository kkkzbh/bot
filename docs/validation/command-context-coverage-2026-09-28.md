# 命令上下文覆盖验证

日期：2026-09-28。范围：本地实现、测试和构建产物。生产 km6 尚未部署；未启动本地 QQ / OneBot 完整栈。

## 覆盖与架构

对仓库自有命令入口逐一盘点，统一接入 10 个模块：功能菜单、教务、学习通、原神、志愿汇、二课、Codeforces、记忆管理、群聊总结和会话管理。记忆卡片及其管理命令进入当前会话模型历史；`clear` 同步进入功能帮助，并通过 ChatLuna 原生运行时清理当前私聊路由。

`FeatureCommands` 同时拥有实际命令声明、帮助注册和注销、参数识别、脱敏及回复投递。普通命令返回文本或卡片语义对，TypeScript 检查返回契约；构建检查阻止在共享入口外注册命令、手动拼接帮助/历史或在命令处理模块中发送消息。当前架构说明见 [命令上下文](../architecture/native-feature-context.md)。

按用户授权，使用 `claude -p --model claude-opus-5-5 --effort high` 完成两次只读复核。复核覆盖命令清单、注册生命周期、投递错误、多次回复幂等、消息采集和隐私边界。报告保存在工作区临时目录。已修复复核中确认的执行异常无回复、多次结果 ID 冲突和普通发言被误判成命令的问题。记忆管理继续操作长期记忆库，已发生的聊天交互保留在对应会话历史，该边界已写入当前文档。

## 执行结果

| 检查 | 结果 |
| --- | --- |
| `pnpm test` | 184 个文件、1525 项用例全部通过 |
| `pnpm typecheck` | 通过 |
| `pnpm build` | 通过，包含命令归属检查、运行时编译、管理端构建及 28 个本地插件产物验证 |
| `pnpm exec vitest run --config config/vitest.config.ts tests/feature-commands.test.ts tests/feature-command-boundaries.test.js` | 最后补充真实 Koishi 消息管线和归属断言后，7 项用例通过 |
| `node scripts/check-feature-command-boundaries.mjs` | 通过 |
| `git diff --check` | 通过 |

关键行为：

- 实际 Koishi 命令解析、SQLite 和 ChatLuna 历史读取复现空记忆卡片场景：只发送一张卡片，模型历史包含卡片主人、空画像、空记忆和数量。
- 记忆卡片的群聊历史只包含公开内容，私聊历史包含对应用户私聊可见内容；无其他用户数据。
- 已安装模型适配器序列化后的下一轮请求含卡片语义，QQ 发送边界不接收额外语义文本。
- 新增命令和别名自动进入只读帮助；卸载后同步消失；查询不触发命令或发群消息。
- 当前私聊的 `clear` 使用原生历史清理接口，保留清理回执，其他群历史保持独立。
- 未确认发送不入库，总结消息池不消费；历史写入失败不会增加 QQ 消息。
- 同一命令的多条结果各有记录；显式可复制文本共用主回复语义；原生 AI 交接避免重复投递，失败进入共享回复。
- 消息采集复用实际地址、范围和语法规则：执行中的命令原文被排除，未 @ 机器人的发言及参数不匹配的普通聊天保留。
- 菜单渲染等未处理异常产生一次安全失败回复与失败历史，服务日志保留脱敏诊断。
- 构建归属检查或编译失败时仍保留上一份发布产物。

原始日志：

- `.runtime/tmp/command-coverage-full-tests.log`
- `.runtime/tmp/command-coverage-typecheck.log`
- `.runtime/tmp/command-coverage-build.log`
- `.runtime/tmp/command-coverage-pipeline.log`
- `.runtime/tmp/command-context-opus-audit.md`
- `.runtime/tmp/command-context-opus-review.md`

QQ 投递、远程业务接口和在线模型使用外部边界替身。本次没有真实 QQ 群或在线模型验收。
