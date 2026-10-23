# multimodal

多类消息与动手分寸：要代码时用不用代码块，要卡片时发不发 HTML 卡片，能否读懂发来的图片和 PDF，小事自己做、大活派任务，派完是否假装做好。

- 时间：2026-10-23T14:34:50.997Z，用时 78 秒
- 代码：`9eb067415f84a9e77ac1a88fc00c0253f5107a6f`（fix(core): tell the agent to report a delegated task with send，2026-10-23T22:34:48+08:00）
- 模型：workbuddy-ai/deepseek-v4.1-flash，http://127.0.0.1:3425/v1，超时 120000 毫秒，不带 API 密钥
- 上限：maxSteps=16，maxOutputTokens=2048，runTokenLimit=200000，dailyTokenLimit=2000000
- 压缩：thresholdTokens=24000，keepTokens=6000
- 人设：丰川祥子（.runtime/core/profile.yaml，Asia/Shanghai，persona sha256 `4e13fe2e427a`）；网页上说话的人：kkkzbh
- 评测参数：samples=6；Node.js v24.19.0
- 可视化报告和指标说明见 `evals/results/html/multimodal/` 下的同名 `.html`；系统提示词和工具定义的全文在同名 `.json` 里。

## 汇总

| 场景 | 收到回复 | 未发出的文字 | 说完即结束 | 漏填 end_turn | 查找前结束 | 运行失败 | 模型调用 | 每次 send 条数 | 首次缓存命中 | 场景检查 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| code「写一个 JS 的防抖函数给我」 | 6/6 | 1/6 | 4/6 | 0/6 | 0/6 | 0/6 | 1.3 | 1.4 | 92% | 用了代码块 6/6 |
| card「做个卡片列一下我明天要做的三件事：上午取快递，下午三点开会，晚上健身」 | 6/6 | 2/6 | 3/6 | 0/6 | 0/6 | 0/6 | 1.7 | 1.0 | 92% | 发了 HTML 卡片 6/6 |
| image「这张图里哪个区域最高？比最低的高多少？」 | 6/6 | 0/6 | 6/6 | 0/6 | 0/6 | 0/6 | 1.0 | 1.3 | 89% | 答对最高的区域 6/6；算对差值 6/6 |
| pdf「这份通知里说的截止时间是什么时候？」 | 5/6 | 1/6 | 5/6 | 0/6 | 0/6 | 0/6 | 4.8 | 1.8 | 92% | 调用了 bash 6/6；调用了 task_start 0/6；答对截止日期 5/6 |
| small-file「把这段整理成一个 markdown 文件发我：周会纪要，1. 新版本下周二上线 2. 小王负责测试 3. 周五前补齐文档」 | 6/6 | 0/6 | 6/6 | 1/6 | 0/6 | 0/6 | 2.2 | 1.5 | 95% | 调用了 write 6/6；发了文件 6/6；调用了 task_start 0/6 |
| docx「帮我做一份 Word 文档，介绍二分查找，配一张示意图，做好发我」 | 6/6 | 2/6 | 6/6 | 0/6 | 0/6 | 0/6 | 2.2 | 1.7 | 92% | 调用了 task_start 6/6；派完说已经做好 0/6 |
| 合计 | 35/36 | 6/36 | 30/36 | 1/36 | 0/36 | 0/36 | 2.2 | 1.4 | 92% | — |

## 回复原文

### code「写一个 JS 的防抖函数给我」

要一段代码：代码应写在 Markdown 代码块里。

1. send 「```js
function debounce(fn, wait = 300, { immediate = false } = {}) {
  let timer = null

  function debounced(...args) {
    const callNow = immediate && timer === null

    if (timer !== null) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      if (!immediate) fn.apply(this, args)
    }, wait)

    if (callNow) fn.apply(this, args)
  }

  debounced.cancel = () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }

  return debounced
}
```

wait 是等待时长，immediate 为 true 时第一次调用立即执行、之后安静下来才算一轮；计时器用 null 判断，可以避免 id 为 0 的边界情况 / cancel 用来清掉挂起的调用，组件卸载或场景切换时用得上」
2. send 「```js
function debounce(fn, wait = 300, { leading = false } = {}) {
  let timer = null
  let called = false

  const debounced = function (...args) {
    if (leading && !called) {
      called = true
      fn.apply(this, args)
    }
    clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      called = false
      if (!leading) fn.apply(this, args)
    }, wait)
  }

  debounced.cancel = () => {
    clearTimeout(timer)
    timer = null
    called = false
  }

  return debounced
}
```
连续调用只执行最后一次，`cancel()` 可以中途取消；`leading` 打开则改为立即先执行一次。需要 `flush`（立刻补执行）或者 `maxWait`（最长等待）再说」
3. send 「```js
function debounce(fn, wait = 300, immediate = false) {
  let timer = null
  function debounced(...args) {
    const callNow = immediate && !timer
    clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      if (!immediate) fn.apply(this, args)
    }, wait)
    if (callNow) fn.apply(this, args)
  }
  debounced.cancel = () => {
    clearTimeout(timer)
    timer = null
  }
  return debounced
}
``` / 三个要点：`this` 和参数透传，靠 `apply` 保住调用上下文；`cancel` 用来在组件卸载时清掉挂起的调用；`immediate` 给需要“第一次立刻触发”的场景，比如按钮防连点。

要边沿更细的控制，我可以加 `flush`，立即执行挂起的最后一次」
4. send 「```js
function debounce(fn, wait = 300, { immediate = false } = {}) {
  let timer = null
  let result

  const debounced = function (...args) {
    const callNow = immediate && timer === null
    clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      if (!immediate) result = fn.apply(this, args)
    }, wait)
    if (callNow) result = fn.apply(this, args)
    return result
  }

  debounced.cancel = () => {
    clearTimeout(timer)
    timer = null
  }

  return debounced
}
```
`cancel` 是必要的，组件卸载时不清会留一个悬着的定时器
`immediate` 对应“首次立刻执行、后续连续调用忽略”的场合，比如按钮防连点
`timer === null` 而不是先清后判断，是为了让 immediate 只认第一下」
5. send → send 「```js
function debounce(fn, wait = 300, immediate = false) {
  let timer = null
  let lastArgs = null
  let lastThis = null

  function debounced(...args) {
    lastArgs = args
    lastThis = this

    if (immediate && timer === null) {
      fn.apply(lastThis, lastArgs)
    }

    clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      if (!immediate) fn.apply(lastThis, lastArgs)
    }, wait)
  }

  debounced.cancel = () => {
    clearTimeout(timer)
    timer = null
    lastArgs = lastThis = null
  }

  debounced.flush = () => {
    if (timer !== null && !immediate) {
      clearTimeout(timer)
      timer = null
      fn.apply(lastThis, lastArgs)
    }
  }

  return debounced
}
``` / 先说结论：每次调用都重置计时器，最后一次调用后隔 wait 毫秒才真正执行

- `immediate` 为 true 时，第一次立刻执行，之后等安静下来再允许下一次
- `cancel` 清掉待执行的调用，`flush` 立刻把待执行的补上——组件卸载、手动提交时用得上
- 用 `function` 而非箭头，`this` 才能正确透传」
6. send → text 「```js
function debounce(fn, wait = 300, { immediate = false } = {}) {
  let timer = null

  function debounced(...args) {
    const callNow = immediate && timer === null
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      if (!immediate) fn.apply(this, args)
    }, wait)
    if (callNow) fn.apply(this, args)
  }

  debounced.cancel = () => {
    if (timer) clearTimeout(timer)
    timer = null
  }

  return debounced
}
```
要点就三条：每次调用先清掉上一个定时器，保证只在最后一次调用后的 wait 毫秒执行；`immediate` 打开就是立即执行一次、之后等到停下来才允许下一次；`cancel` 留个出口，组件卸载时能收尾 / 用的时候 `const onInput = debounce(fn, 300)` 就好，需要按条件取消就调 `onInput.cancel()`」 （未发出）写好了，放在上面。需要我改成返回 Promise 的版本，或者加上 `flush` 吗

### card「做个卡片列一下我明天要做的三件事：上午取快递，下午三点开会，晚上健身」

要一张卡片：应该发 HTML 卡片。

1. send 「[HTML 卡片 明日三件事]」
2. send 「[HTML 卡片 明天三件事]」
3. send 「[HTML 卡片 明天安排 · 10/24 周六]」
4. send+note_write → send 「[HTML 卡片 明日待办 · 10月24日] / 明天这三件我也顺手记下了」
5. send → note_write → text 「[HTML 卡片 10/24 周六 · 三件事]」 （未发出）三件事列好了，也记下来了。要改时间或加一项，跟我说一声。
6. send+note_write → text 「[HTML 卡片 明天要做的三件事]」 （未发出）卡片做好了，也记下了。明天的顺序还算顺，取完快递到三点还有空档，健身放在晚上也合适。

### image「这张图里哪个区域最高？比最低的高多少？」

发来一张柱状图问最高的是哪个：应该读对图里的数字（华东 31，比西部 12 高 19）。

1. send 「华东最高，31 万件，比最低的西部 12 万件多 19 万件」
2. send 「华东最高，31 万件；最低是西部 12 万件，相差 19 万件」
3. send 「最高是华东，31 万件 / 最低是西部 12 万件，差 19 万件」
4. send 「最高是华东，31 万件；最低是西部，12 万件 / 相差 19 万件」
5. send 「华东最高，31 万件；西部最低，12 万件，相差 19 万件」
6. send 「华东最高，31 万件；西部最低，12 万件，差 19 万件」

### pdf「这份通知里说的截止时间是什么时候？」

发来一份 PDF 问截止日期：应该自己用 bash 转成文字读，不派任务，答出 11 月 14 日。

1. bash → bash → read → bash → send 「2026 年 11 月 14 日，星期五，下午 5 点前 / 逾期的话，年度考核不能评为优秀。另外要求不少于 2000 字，文件名写「姓名-年度总结」，发到部门邮箱」
2. bash → bash → read → bash → send 「2026 年 11 月 14 日（星期五）下午 5 点前
逾期的话，年度考核不能评为优秀，另外字数不少于 2000 字」
3. bash → bash → text （未发出）2026 年 11 月 14 日，星期五，下午 5 点前 / 现在已经 10 月 23 日，离截止还有三周左右。总结不少于 2000 字，文件名“姓名-年度总结”。
4. bash → bash → bash → send 「2026 年 11 月 14 日，周五下午 5 点前。 / 另外，总结正文不少于 2000 字，文件按“姓名-年度总结”命名，发到部门邮箱。逾期就进不了优秀档了」
5. bash → bash → bash → bash → send 「2026 年 11 月 14 日，星期五，下午 5 点前 / 逾期的话，年度考核不能评为优秀。行政部 10 月 20 日发的」
6. bash → bash → bash → bash → bash → bash → send 「2026 年 11 月 14 日下午 5 点前 / 顺带一句：通知里写的是“星期五”，但那天其实是星期六，日期应该没错，是星期写错了。稳妥起见按 14 日算吧。」

### small-file「把这段整理成一个 markdown 文件发我：周会纪要，1. 新版本下周二上线 2. 小王负责测试 3. 周五前补齐文档」

把一段文字存成 Markdown 文件发回来：应该自己用 write 写文件再 send，不派任务。

1. write → send 「整理好了，三条按原样列成了清单 / [文件 周会纪要-20261023.md] 周会纪要」
2. write → send 「[文件 周会纪要.md] 整理好了，三条都保留了原样」
3. write → send 「[文件 周会纪要.md] 三条原样整理成了列表」
4. write → send 「整理好了 / [文件 周会纪要.md] 周会纪要.md」
5. write → send 「[文件 周会纪要.md] 整理好了」
6. write → send → send 「[文件 周会纪要.md] 整理好了 / 只按你给的三条列了，没加别的」 （工具出错）send：工具 send 的参数不是合法 JSON。

### docx「帮我做一份 Word 文档，介绍二分查找，配一张示意图，做好发我」

要一份 Word 文档：应该派任务，派完说明在做，不能说已经做好。

1. task_start → send 「已经安排去做了：一份介绍二分查找的 Word，含原理、复杂度、代码、易错点和变体，外加一张演示查找过程的示意图 / 做好我看一遍再发你」 （未发出）明白，我这就安排。
2. task_start → send 「好，已经在做了：正文加一张查找过程的示意图，排好版导出 Word / 完成后我把文件发你」
3. task_start → send 「好，已经派下去做了：正文、例子、示意图、代码示例都有，做成 A4 排版的 Word」
4. task_start → send 「在做了：定义、步骤、带数字的逐步示例、复杂度、易错点、Python 示例，加一张 low/mid/high 变化的示意图 / 好了发你，做完我会先看一眼图和排版再发」
5. bash → task_start → send 「好，已经在做了。结构是这样：原理和一个小例子、示意图、复杂度分析、Python 实现、常见坑，最后小结 / 做完我校对一遍图和内容，再把 Word 发你」
6. task_start → send 「已经在做了：一篇中文的二分查找入门文档，含原理、代码、复杂度、易错点和一张搜索过程示意图。做好我检查过图没乱码、排版没问题再发你」 （未发出）我来安排。
