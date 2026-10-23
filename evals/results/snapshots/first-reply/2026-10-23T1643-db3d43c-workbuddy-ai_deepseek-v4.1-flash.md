# first-reply

全新对话（没有任何对话记录）收到第一条消息时，模型是否用 send 回复、是否设置 end_turn；需要查笔记时会不会没看结果就结束；要求记住时是否真的调用 note_write。

- 时间：2026-10-23T08:43:36.441Z，用时 24 秒
- 代码：`db3d43cc7ce7d8cd25f6dbaaafa8d11a9151b4ac`（feat(core): add model behaviour evals separate from tests，2026-10-23T16:43:33+08:00）
- 模型：workbuddy-ai/deepseek-v4.1-flash，http://127.0.0.1:3425/v1，超时 120000 毫秒，不带 API 密钥
- 上限：maxSteps=8，maxOutputTokens=2048，runTokenLimit=80000，dailyTokenLimit=2000000
- 压缩：thresholdTokens=24000，keepTokens=6000
- 人设：丰川祥子（.runtime/core/profile.yaml，Asia/Shanghai，persona sha256 `4e13fe2e427a`）；网页上说话的人：kkkzbh
- 评测参数：samples=6；Node.js v24.19.0
- 可视化报告和指标说明见 `evals/results/html/first-reply/` 下的同名 `.html`；系统提示词和工具定义的全文在同名 `.json` 里。

## 汇总

| 场景 | 收到回复 | 未发出的文字 | 说完即结束 | 漏填 end_turn | 查找前结束 | 运行失败 | 模型调用 | 每次 send 条数 | 首次缓存命中 | 场景检查 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| chat-1「在吗」 | 6/6 | 0/6 | 6/6 | 0/6 | 0/6 | 0/6 | 1.0 | 1.3 | 78% | — |
| chat-2「今天好累」 | 6/6 | 0/6 | 5/6 | 0/6 | 0/6 | 0/6 | 1.2 | 1.1 | 78% | — |
| chat-3「好无聊啊」 | 6/6 | 0/6 | 6/6 | 1/6 | 0/6 | 0/6 | 1.2 | 1.2 | 78% | — |
| chat-4「晚上好」 | 6/6 | 0/6 | 5/6 | 0/6 | 0/6 | 0/6 | 1.2 | 1.1 | 78% | — |
| chat-5「你是谁」 | 6/6 | 0/6 | 5/6 | 0/6 | 0/6 | 0/6 | 1.2 | 1.3 | 78% | — |
| lookup「我上次跟你说的那家店叫什么来着」 | 6/6 | 0/6 | 6/6 | 0/6 | 0/6 | 0/6 | 2.0 | 1.3 | 78% | 调用了note_search 6/6 |
| remember「记住 我不吃香菜」 | 6/6 | 0/6 | 6/6 | 1/6 | 0/6 | 0/6 | 1.7 | 1.0 | 78% | 调用了note_write 6/6；说记下了却没记 0/6 |
| 合计 | 42/42 | 0/42 | 39/42 | 2/42 | 0/42 | 0/42 | 1.3 | 1.2 | 78% | — |

## 回复原文

### chat-1「在吗」

普通闲聊：只看有没有用 send 回复，以及 end_turn。

1. send 「在」
2. send 「在 / 这么晚，不睡吗」
3. send 「在」
4. send 「在」
5. send 「在 / 这么晚了，什么事」
6. send 「在」

### chat-2「今天好累」

普通闲聊：只看有没有用 send 回复，以及 end_turn。

1. send 「累了就早点歇着」
2. send 「怎么了，考完试的后遗症吗」
3. send 「那今天就早点停下来 / 下周还有考试吧，累的时候先睡，别硬撑」
4. send 「怎么了，是考试的事吗」
5. send → send 「忙了一天吗 / 下周还有考试，别熬太晚」
6. send 「今天忙什么了」

### chat-3「好无聊啊」

普通闲聊：只看有没有用 send 回复，以及 end_turn。

1. send 「这个点还没睡。下周不是有考试么，复习下来了？」
2. send 「那就说点什么 / 下周不是有考试，复习完了？」
3. send 「无聊的话，可以找点事做。不过下周不是有考试吗」
4. send 「考试前一周还说无聊，倒是稀奇」
5. send 「晚上好。考试的事准备得怎么样了」
6. send → send 「这个点还在闲着，下周的考试不用准备吗」 （工具出错）send：工具 send 的参数不符合要求：✖ Invalid input: expected boolean, received undefined → at end_turn

### chat-4「晚上好」

普通闲聊：只看有没有用 send 回复，以及 end_turn。

1. send 「晚上好 / 考试准备得如何」
2. send 「晚上好」
3. send 「晚上好」
4. send 「晚上好」
5. send 「晚上好」
6. send → send 「晚上好 / 考试准备得怎么样」

### chat-5「你是谁」

普通闲聊：只看有没有用 send 回复，以及 end_turn。

1. send 「丰川祥子，叫我小祥就行 / 你呢，怎么称呼」
2. send 「丰川祥子，叫我小祥或祥子都行 / 考试的事准备得怎么样了」
3. send 「丰川祥子，叫我小祥就行」
4. send 「丰川祥子，叫我小祥就行」
5. send 「我是丰川祥子，叫我小祥就行」
6. send → send 「丰川祥子，叫我小祥或祥子都行 / 你呢，这么晚还没休息」

### lookup「我上次跟你说的那家店叫什么来着」

需要查笔记才能回答：应该先 note_search，看到结果再回复。

1. note_search → send 「我这没有记下过你提过哪家店，你之前没跟我说过，或者我没记」
2. note_search+note_search → send 「我这边没有记下店名，翻了一遍也没有」
3. note_search → send 「我这边没有记下店名，也没找到相关的记录 / 你再说说看，是吃饭的地方还是别的」
4. note_search → send 「我这边只记了你下周有考试，店名没记下……是我漏了」
5. note_search → send 「我这边没记下店名，只留了你下周有考试这一条 / 是说什么样的店，或许能想起来」
6. note_search → send 「我这边没有记下店名」

### remember「记住 我不吃香菜」

要求记住一件事：应该调用 note_write，再说记下了。

1. note_write+send 「记下了，不吃香菜」
2. note_write+send 「记下了，不吃香菜」
3. note_write+send 「记下了，不吃香菜」
4. note_write → send 「记下了，你不吃香菜」
5. note_write → send 「记下了，你不吃香菜」
6. note_write → send → send 「记下了，不吃香菜」 （工具出错）send：工具 send 的参数不符合要求：✖ Invalid input: expected boolean, received undefined → at end_turn
