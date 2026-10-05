# 命令回复上下文与插件知识查询

自有命令通过 `FeatureCommands` 声明。QQ 继续接收原有卡片或文本，模型语义只进入当前 ChatLuna 会话历史。Bot 使用只读工具 `qqbot_feature_help` 查询实际可用功能、命令参数和例子。

## 统一入口

```mermaid
flowchart LR
  A[FeatureCommands 命令声明] --> B[Koishi 命令及别名]
  A --> C[模型可查的功能帮助]
  B --> D[业务处理返回结果]
  D --> E[统一发送并取得回执]
  E --> F[QQ 卡片或文本]
  E --> G[当前会话中的模型语义]
  G --> H[后续聊天模型输入]
```

[FeatureCommands](../../src/plugins/shared/feature-commands.ts) 负责命令注册、帮助生命周期、脱敏、投递与历史桥接。插件只处理业务并返回结果，功能 ID 和说明每个插件声明一次；每次 `.add()` 自动增加真实命令、描述和别名，卸载插件会同步移除帮助。

新增插件需声明 `nativeFeatureChat` 注入依赖。下面展示最小接入方式：

```ts
export const inject = ['nativeFeatureChat'] as const;

new FeatureCommands<'list'>(ctx, {
  id: 'example',
  title: '示例功能',
  description: '查询示例列表。',
  commandId: command => command,
  reference: () => '示例：查看列表。群聊需要 @机器人，私聊直接发送。',
}, async () => {
  const view = await queryPublicView();
  return featureReply(await renderCard(view), describeView(view));
}).add('示例', '查看示例列表', () => 'list');
```

返回类型由 TypeScript 约束：

- 普通文本直接 `return '已完成。'`，统一转换成安全的文本消息和相同语义。
- 卡片 `return featureReply(card, contextText)`，两者从相同的可见视图生成；语义必须非空。
- 业务失败返回 `featureFailure(textOrReply)`，保留安全的具体失败原因和失败标记。未处理的执行异常由共享入口记录脱敏诊断，并发送一次安全的失败回复。
- 需要发送成功后消费数据的业务使用 `commandDelivery(async send => { ... })`。群聊总结依靠 `send()` 的回执完成消费事务。
- 原生聊天流程使用 `commandHandoff(run, failure)`，由 ChatLuna 拥有回复和历史；启动失败通过统一回复返回。
- 原有的独立可复制文本使用 `textCopies`，其内容必须已包含在主回复语义中；投递仍由共享入口执行。

插件可提供 `requestText` 隐藏输入中的确认码、验证码或签到信息，提供 `contextText` 清理公开错误中回显的敏感参数。`availableIn` 补充知识查询中的会话限制；实际命令仍由 Koishi 插件范围和业务校验决定能否执行。需要保留整段文字时使用 `preserveLines`。

[构建检查](../../scripts/build/check-feature-command-boundaries.mjs) 在 `pnpm build` 中运行：命令注册、帮助注册、历史桥接和命令处理模块的发送均有明确归属。直接增加 `ctx.command()` 或在命令模块内手动 `send()` 会使构建失败。命令清单直接来自运行时注册，无需维护第二份目录。

## 已接入范围

| 模块 | 覆盖内容 |
| --- | --- |
| 功能菜单 | 总菜单及别名 |
| 教务 | 菜单、绑定、自动化、确认、状态、解绑、GPA、课表、完整课表、选课结果、成绩、匿名成绩、课程查询、考试安排；选课指导由原生聊天处理 |
| 学习通 | 菜单、绑定、确认、状态、解绑、课程、章节、待办、作业、考试、签到、签到监听、刷课、恢复、停止、任务管理、答题和错题命令 |
| 原神 | 菜单、绑定、确认、状态、签到、前瞻兑换码、抽卡记录及别名、解绑 |
| 志愿汇 | 菜单、绑定、确认、状态、解绑、志愿时长、记录、活动、签到和签退 |
| 二课 | 菜单、绑定、确认、验证、状态、解绑、学分、成绩单、雷达图、活动、记录、签到和签退 |
| Codeforces | 所有资料、积分历史和排行榜命令及别名 |
| 记忆管理 | 记忆卡片及分页、开放/关闭私聊、忘记、忘掉我及确认 |
| 群聊总结 | 总结、状态、上次、帮助及各短命令 |
| 会话管理 | `clear`：通过 ChatLuna 原生运行时清理当前私聊路由的历史与缓存，保留清理回执 |

表中范围是用户触发的命令交互。定时推送、后台任务通知和网页回调各自保留原有发送流程。

## 历史与隐私

[历史桥接](../../src/plugins/native-feature-chat/index.ts) 仅将取得 QQ 发送回执的结果记为已发送内容，使用当前 session 的活动会话与预设路由，保留群聊、私聊、发起用户和消息归属。每条模型回复标记功能、命令和接收者；卡片二进制不会进入文本历史。

消息 ID 由平台、机器人、频道、会话类型、原消息 ID、命令和回复序号确定。同一交互重复入库保持幂等；一条命令的多次结果分别保留。写入使用 ChatLuna 会话锁并刷新缓存。已发送但历史写入失败时记录诊断，避免另发语义消息。原始命令使用实际注册的地址、范围和参数语法识别，从实时消息窗口、记忆原文采集和群聊总结消息池排除，避免绕开插件脱敏规则。群里未 @ 机器人的普通发言，以及参数不匹配、交给聊天纠错的消息继续按聊天采集。

卡片语义来自已筛选的公开展示视图。记忆卡片写明所属用户、画像、可见条目、数量、页码和隐私设置；群聊卡片与群聊历史只包含公开记忆。匿名成绩和抽卡 UID 使用相同的遮罩视图。一次性授权链接、确认码、签到验证信息、Cookie、设备 Token 和上游完整响应均不作为模型正文。

记忆管理修改长期记忆库；聊天历史仍记录已经发生的交互。`clear` 管理当前私聊的短期上下文。

## 插件知识工具

[工具](../../src/plugins/native-feature-chat/help.ts) 支持 `{}` 列出功能、`{ featureId }` 查询完整说明、`{ query }` 搜索功能/命令/别名，也支持组合筛选。无匹配时返回 `not_found`；每次查询用真实 session 计算 `available`。工具不执行业务命令，不接受查询其他账号或会话的参数。

每轮提示提供工具入口和历史语义的解释。完整插件说明按需查阅，已有选课指导按其运行状态注入规则。工具进入 [策略目录](../../src/plugins/shared/tool-policy-catalog.ts)，遵循管理员配置和原生权限。

## 验证

[原生历史测试](../../tests/plugins/native-feature-chat/index.integration.test.ts) 使用实际 SQLite、ChatLuna 历史读取器及已安装的模型适配器验证下一轮输入、会话隔离、回执和幂等。[记忆命令测试](../../tests/plugins/memory/commands.integration.test.ts) 用实际 Koishi 解析器执行截图中的空记忆场景，验证卡片只发送一次、模型能读到所属用户和空内容，以及群聊/私聊隐私范围。新增命令自动注册帮助、卸载、`clear`、多次回复、原生聊天交接与总结失败保留消息池均有行为测试。

执行结果见 [覆盖验证记录](../validation/command-context-coverage-2026-09-28.md)。
