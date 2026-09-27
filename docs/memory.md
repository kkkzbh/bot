# 用户记忆

记忆面向 QQ 用户，不按群隔离。系统分四层；当前已实现 L1 原文记录、本机 embedding 服务和 L2/L3 写入。检索注入、工具与用户命令按下文设计在后续实现。

| 层 | 内容 | 保留 | 状态 |
| --- | --- | --- | --- |
| L0 | ChatLuna 当前历史：原文和按说话人的压缩摘要 | 会话内 | 已实现，见[自然对话核心](dialogue-core.md) |
| L1 | 所有群和私聊的每条消息，以及 bot 已送达的回复 | 30 天 | 已实现 |
| L2 | 对话片段整理出的情节：参与者、时间、摘要、关键消息 | 长期 | 写入已实现 |
| L3 | 按人的原子事实和画像 | 长期，可衰减 | 事实写入已实现，画像重建待实现 |

## L1 原文

`@qqbot/memory` 在中间件最前面记录 onebot 群聊和私聊的入站消息，跳过 bot 自身回显和控制台沙盒。bot 回复在历史写回确认送达的文本后，通过 `qqbot/reply-delivered` 事件记录，`replyToUserKeys` 为本轮触发者，以及合并输入中的全部说话人。定时任务等没有提问者的消息不做归属。

- 会话键与回复队列键相同：`<platform>:<selfId>:group:<id>` 或 `<platform>:<selfId>:private:<userId>`；用户键为 `<platform>:<userId>`。
- 同一会话按平台消息 ID 去重；bot 回复使用 `reply:<runId>`。
- 敏感度按来源确定：群消息 `open`，私聊 `private`。后续抽取判定为敏感的证据消息会升级为 `sensitive`。
- 每 6 小时和启动时删除超过 `retentionDays` 的原文。

## Embedding 服务

`qqbot-embedding.service` 在 km6 CPU 上运行 Qwen3-Embedding-0.6B，只监听回环地址。部署、凭据和模型校验见[部署说明](../deploy/README.md#cpu-text-embedding)。向量为 1024 维，已归一化。

## L2/L3 写入

- 只处理 `groupAllowlist` 中的群和私聊（`privateEnabled`，默认开启）；其他会话只记 L1。
- 新消息进入会话的开放片段。片段 token 数达到窗口时封口排队：`窗口 = clamp(最近 24 小时 token ÷ dailyBudget, windowMinTokens, windowMaxTokens)`，默认每日 4 次、6k–24k token，按 CJK 字符 1 token、其他字符 4 个 1 token 估算。没有空闲触发。
- 当天已封口的次数达到预算后，新片段推迟到 `nightlyHour` 处理；所有会话每天完成的整理数达到 `globalDailyLimit` 后同样推迟。
- 维护任务在删除 L1 前，把最早消息满 `expiryDays`（默认 28 天）的开放片段强制排队。
- worker 逐个处理片段，阶段依次为 load、filter、candidates、extract、validate、embed、apply：
  - 有效发言少于 5 条或大量重复时标为 skipped，不调用模型。
  - 为每个说话人取出与本段发言最相近的 10 条已有事实作为候选。
  - 调用 `memory.extract`（缺少绑定时沿用主聊天模型）一次，同时输出情节和逐人的事实操作。
  - 校验证据消息属于本段，并包含说话人本人的发言；更新和作废只能针对该说话人的候选事实。不合格的操作逐条拒绝，原因计入片段的 `outcome`。
  - 在一个事务中写入情节、参与者、事实与作废链，把敏感证据消息升级为 `sensitive`，并标记相关画像待重建。
- 失败保留阶段、上游 HTTP 状态和提供方错误码，5 分钟、30 分钟后重试，第三次失败标为 failed。重启时处理中的片段重新排队。

## 检索（设计）

- L3：每轮注入本轮参与者的画像和最相关的事实，采用向量与二元组 BM25 混合打分，跨会话。
- L2：当前会话，加上其他会话中当前参与者参与过的情节。
- L1：当前会话的全部原文；跨会话只包含本人的发言和 bot 对本人的回复。
- 群聊中只有本人发起的检索才会出现他的私聊内容。`private` 默认只返回占位，`sensitive` 始终只返回不含话题的占位；bot 遇到占位时提议私聊继续。本人执行 `记忆 开放私聊` 后，`private` 按 `open` 处理；空窗期尚未审查的私聊原文带“未经敏感审查”标记，只用于理解，不在群里复述。
- 用户命令：`记忆`、`忘记 <编号>`、`记忆 开放私聊` / `记忆 关闭私聊`、`忘掉我`。
