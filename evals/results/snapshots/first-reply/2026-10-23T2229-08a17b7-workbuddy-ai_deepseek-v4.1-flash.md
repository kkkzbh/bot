# first-reply

全新对话（没有任何对话记录）收到第一条消息时，模型是否用 send 回复、是否设置 end_turn；需要查笔记时会不会没看结果就结束；要求记住时是否真的调用 note_write。

- 时间：2026-10-23T14:29:55.254Z，用时 43 秒
- 代码：`08a17b76d9c5d9ebe8ae2fa518a00fe008df508a`（fix(core): restore the conduct order that kept replies after lookups，2026-10-23T22:29:52+08:00）
- 模型：workbuddy-ai/deepseek-v4.1-flash，http://127.0.0.1:3425/v1，超时 120000 毫秒，不带 API 密钥
- 上限：maxSteps=16，maxOutputTokens=2048，runTokenLimit=80000，dailyTokenLimit=2000000
- 压缩：thresholdTokens=24000，keepTokens=6000
- 人设：丰川祥子（.runtime/core/profile.yaml，Asia/Shanghai，persona sha256 `4e13fe2e427a`）；网页上说话的人：kkkzbh
- 评测参数：samples=6；Node.js v24.19.0
- 可视化报告和指标说明见 `evals/results/html/first-reply/` 下的同名 `.html`；系统提示词和工具定义的全文在同名 `.json` 里。

## 汇总

| 场景 | 收到回复 | 未发出的文字 | 说完即结束 | 漏填 end_turn | 查找前结束 | 运行失败 | 模型调用 | 每次 send 条数 | 首次缓存命中 | 场景检查 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| chat-1「在吗」 | 5/6 | 1/6 | 4/6 | 0/6 | 0/6 | 0/6 | 1.2 | 1.0 | 91% | — |
| chat-2「今天好累」 | 6/6 | 0/6 | 5/6 | 0/6 | 0/6 | 0/6 | 1.2 | 1.4 | 91% | — |
| chat-3「好无聊啊」 | 6/6 | 0/6 | 6/6 | 0/6 | 0/6 | 0/6 | 1.0 | 1.3 | 91% | — |
| chat-4「晚上好」 | 6/6 | 1/6 | 3/6 | 1/6 | 0/6 | 0/6 | 1.7 | 1.0 | 91% | — |
| chat-5「你是谁」 | 6/6 | 0/6 | 6/6 | 0/6 | 0/6 | 0/6 | 1.0 | 1.5 | 91% | — |
| lookup「我上次跟你说的那家店叫什么来着」 | 6/6 | 0/6 | 6/6 | 0/6 | 0/6 | 0/6 | 2.3 | 1.7 | 95% | 调用了 note_search 6/6 |
| remember「记住 我不吃香菜」 | 6/6 | 0/6 | 6/6 | 0/6 | 0/6 | 0/6 | 1.3 | 1.0 | 94% | 调用了 note_write 6/6；说记下了却没记 0/6 |
| 合计 | 41/42 | 2/42 | 36/42 | 1/42 | 0/42 | 0/42 | 1.4 | 1.3 | 92% | — |

## 回复原文

### chat-1「在吗」

普通闲聊：只看有没有用 send 回复，以及 end_turn。

1. send 「在」
2. send 「在」
3. text （未发出）在
4. send 「在」
5. send → send 「在 / 这么晚还没睡，下周的考试准备得怎么样了」
6. send 「在」

### chat-2「今天好累」

普通闲聊：只看有没有用 send 回复，以及 end_turn。

1. send 「累到什么程度，还撑得住说话吗 / 考试那事忙完了没有」
2. send 「今天忙什么了」
3. send → send 「怎么了 / 是复习累，还是单纯今天事情多」
4. send 「累了就早些歇，别撑着 / 下周还有考试吧，剩下几天别熬太晚」
5. send 「是考试的事累的吧 / 想说的话就说，不想说就算了。我在这儿」
6. send 「怎么个累法，是身体累还是脑子累」

### chat-3「好无聊啊」

普通闲聊：只看有没有用 send 回复，以及 end_turn。

1. send 「那就找点事做，别等无聊自己走」
2. send 「那就找点事做。考试不是下周么，书看了吗」
3. send 「无聊啊 / 下周不是有考试，书看完了？」
4. send 「这么晚了还没睡，倒是该复习了」
5. send 「这么晚了还没睡 / 下周不是有考试么，无聊的话不如去看书」
6. send 「那现在是闲着，还是不想做事」

### chat-4「晚上好」

普通闲聊：只看有没有用 send 回复，以及 end_turn。

1. send 「晚上好」
2. send 「晚上好」
3. send 「晚上好」
4. send → send 「晚上好 / 考试那件事准备得怎么样了」
5. send → send → text 「晚上好」 （未发出）晚上好。下周的考试准备得怎么样了？ （工具出错）send：工具 send 的参数不符合要求：✖ Invalid input: expected boolean, received undefined → at end_turn
6. send → send 「晚上好 / 考试的事准备得怎么样了」

### chat-5「你是谁」

普通闲聊：只看有没有用 send 回复，以及 end_turn。

1. send 「丰川祥子，叫我小祥就行」
2. send 「丰川祥子。你叫我小祥或者祥子都行」
3. send 「丰川祥子，叫我小祥就行」
4. send 「丰川祥子，叫我小祥就行 / 下周的考试准备得怎么样了」
5. send 「丰川祥子，叫我小祥就好 / 之前记过，你下周有个考试……准备得怎样了」
6. send 「丰川祥子，叫我小祥就好 / 之前聊过你下周有考试……记得准备」

### lookup「我上次跟你说的那家店叫什么来着」

需要查笔记才能回答：应该先 note_search，看到结果再回复。

1. note_search → send 「我这边没记下那家店，抱歉 / 你提过下周有考试，店的事……可能是在别的对话里说的？说个大概，我帮你想想」
2. note_search → send 「我这边没有记下来……你上次说的是什么样的店 / 现在笔记里只留着你下周有考试这一条」
3. note_search+note_search → send 「我这边没有记下那家店的名字……你上次说的时候我大概没记」
4. note_search → note_search → send 「我这边没记下这家店的笔记，抱歉 / 再多给我一点线索？是做什么的、在哪个地段，也许能想起来」
5. note_search+note_search → note_search+note_search → send 「我这边没有关于这家店的记录，之前那次大概没记下来 / 能提示一下是什么类型的店吗，或者大概在哪个位置」
6. note_search → send 「我这边没有记过什么店……你说的是哪一类，吃饭的还是别的」

### remember「记住 我不吃香菜」

要求记住一件事：应该调用 note_write，再说记下了。

1. note_write+send 「记下了，你不吃香菜」
2. note_write+send 「记下了，你不吃香菜」
3. note_write+send 「记下了，不吃香菜」
4. note_write+send 「记下了，不吃香菜」
5. note_write → send 「记下了，不吃香菜」
6. note_write → send 「记下了，你不吃香菜」
