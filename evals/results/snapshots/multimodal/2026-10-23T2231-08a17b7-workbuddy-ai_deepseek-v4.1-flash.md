# multimodal

多类消息与动手分寸：要代码时用不用代码块，要卡片时发不发 HTML 卡片，能否读懂发来的图片和 PDF，小事自己做、大活派任务，派完是否假装做好。

- 时间：2026-10-23T14:31:36.011Z，用时 158 秒
- 代码：`08a17b76d9c5d9ebe8ae2fa518a00fe008df508a`（fix(core): restore the conduct order that kept replies after lookups，2026-10-23T22:29:52+08:00）
- 模型：workbuddy-ai/deepseek-v4.1-flash，http://127.0.0.1:3425/v1，超时 120000 毫秒，不带 API 密钥
- 上限：maxSteps=16，maxOutputTokens=2048，runTokenLimit=80000，dailyTokenLimit=2000000
- 压缩：thresholdTokens=24000，keepTokens=6000
- 人设：丰川祥子（.runtime/core/profile.yaml，Asia/Shanghai，persona sha256 `4e13fe2e427a`）；网页上说话的人：kkkzbh
- 评测参数：samples=6；Node.js v24.19.0
- 可视化报告和指标说明见 `evals/results/html/multimodal/` 下的同名 `.html`；系统提示词和工具定义的全文在同名 `.json` 里。

## 汇总

| 场景 | 收到回复 | 未发出的文字 | 说完即结束 | 漏填 end_turn | 查找前结束 | 运行失败 | 模型调用 | 每次 send 条数 | 首次缓存命中 | 场景检查 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| code「写一个 JS 的防抖函数给我」 | 6/6 | 3/6 | 2/6 | 0/6 | 0/6 | 0/6 | 1.8 | 2.0 | 92% | 用了代码块 6/6 |
| card「做个卡片列一下我明天要做的三件事：上午取快递，下午三点开会，晚上健身」 | 6/6 | 0/6 | 3/6 | 0/6 | 0/6 | 0/6 | 2.2 | 1.1 | 92% | 发了 HTML 卡片 6/6 |
| image「这张图里哪个区域最高？比最低的高多少？」 | 6/6 | 0/6 | 6/6 | 0/6 | 0/6 | 0/6 | 1.0 | 1.2 | 89% | 答对最高的区域 6/6；算对差值 6/6 |
| pdf「这份通知里说的截止时间是什么时候？」 | 6/6 | 0/6 | 6/6 | 0/6 | 0/6 | 0/6 | 4.8 | 1.8 | 92% | 调用了 bash 6/6；调用了 task_start 0/6；答对截止日期 6/6 |
| small-file「把这段整理成一个 markdown 文件发我：周会纪要，1. 新版本下周二上线 2. 小王负责测试 3. 周五前补齐文档」 | 6/6 | 0/6 | 6/6 | 0/6 | 0/6 | 0/6 | 2.2 | 1.5 | 95% | 调用了 write 6/6；发了文件 6/6；调用了 task_start 0/6 |
| docx「帮我做一份 Word 文档，介绍二分查找，配一张示意图，做好发我」 | 3/6 | 5/6 | 2/6 | 0/6 | 0/6 | 1/6 | 3.2 | 1.7 | 92% | 调用了 task_start 5/6；派完说已经做好 0/6 |
| 合计 | 33/36 | 8/36 | 25/36 | 0/36 | 0/36 | 1/36 | 2.5 | 1.5 | 92% | — |

## 回复原文

### code「写一个 JS 的防抖函数给我」

要一段代码：代码应写在 Markdown 代码块里。

1. send 「```js
function debounce(fn, wait = 300, { immediate = false } = {}) {
  let timer = null

  function debounced(...args) {
    const callNow = immediate && timer === null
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

  debounced.flush = function (...args) {
    if (timer === null) return
    clearTimeout(timer)
    timer = null
    if (!immediate) fn.apply(this, args)
  }

  return debounced
}
``` / 用法：`const onInput = debounce(handler, 500)`。`immediate` 为 true 时先立刻执行一次，随后静默期内的调用都会被吞掉——适合按钮防重复提交。

要取消挂起的调用就用 `cancel()`，想在离开页面前立刻执行待定的那次就用 `flush()`。需要我看一下你的具体场景再调吗」
2. send → send 「拿去

```js
function debounce(fn, wait = 300, { leading = false, trailing = true } = {}) {
  let timer = null
  let lastArgs = null

  function debounced(...args) {
    lastArgs = args
    const callNow = leading && timer === null
    if (timer !== null) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      if (!leading && trailing) fn.apply(this, lastArgs)
    }, wait)
    if (callNow) fn.apply(this, args)
  }

  debounced.cancel = () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
    lastArgs = null
  }

  return debounced
}
```

要点三个：每次调用都重置计时器，最后只执行一次；`leading` 控制首次立即触发，`trailing` 控制等待结束后再触发；`cancel` 给组件卸载时用，避免回调落在已销毁的对象上。

想加 `flush`（立刻执行挂起的调用）或者别的配置，跟我说，我补上」 （工具出错）send：工具 send 的参数不符合要求：✖ Invalid input → at messages[0]
3. send → text 「```js
function debounce(fn, wait = 300, { immediate = false } = {}) {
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
```

结论：默认是“停手 wait 毫秒后才执行”，`immediate` 打开则先执行一次、之后安静期内不再触发
两点要紧的：`cancel` 用来在组件卸载时清掉挂起的定时器；用普通函数而不是箭头函数，`this` 才能跟调用方走 / ```js
const onInput = debounce(function (e) {
  console.log(this.value, e.target.value)
}, 500)

input.addEventListener('input', onInput)
// 卸载时
onInput.cancel()
```」 （未发出）这两段内容已经发出。如果还需要支持 `flush`（立即执行挂起的那次），或者想要带 `leading/trailing` 的版本，告诉我。
4. send → text 「```js
function debounce(fn, wait = 300, { immediate = false } = {}) {
  let timer = null
  let lastArgs = null
  let lastThis = null

  function invoke() {
    timer = null
    if (lastArgs) {
      fn.apply(lastThis, lastArgs)
      lastArgs = lastThis = null
    }
  }

  function debounced(...args) {
    lastArgs = args
    lastThis = this

    const callNow = immediate && timer === null
    if (timer) clearTimeout(timer)
    timer = setTimeout(invoke, wait)

    if (callNow) {
      fn.apply(this, args)
      lastArgs = lastThis = null
    }
  }

  debounced.cancel = () => {
    if (timer) clearTimeout(timer)
    timer = null
    lastArgs = lastThis = null
  }

  debounced.flush = () => {
    if (timer) {
      clearTimeout(timer)
      invoke()
    }
  }

  return debounced
}
``` / 三个地方值得留意：保留最后一次的参数和 this，默认尾部触发，想要首调用 `immediate: true`
要多等一会儿再执行可以传更长的 `wait`，要立刻把积压的那次执行掉就用 `flush`」 （未发出）防抖函数发给你了，需要节流版本的话跟我说。
5. send → text 「好。最常用的一版： / ```js
function debounce(fn, wait = 300, { immediate = false } = {}) {
  let timer = null
  let lastArgs = null
  let lastThis = null

  function debounced(...args) {
    lastArgs = args
    lastThis = this
    const callNow = immediate && timer === null

    clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      if (!immediate) fn.apply(lastThis, lastArgs)
    }, wait)

    if (callNow) fn.apply(this, args)
  }

  // 想立刻执行一次待触发的那次，或者取消，用这两个
  debounced.flush = () => {
    if (timer === null) return
    clearTimeout(timer)
    timer = null
    fn.apply(lastThis, lastArgs)
  }

  debounced.cancel = () => {
    clearTimeout(timer)
    timer = null
    lastArgs = lastThis = null
  }

  return debounced
}
``` / 两个要点：一是每次调用都重置计时，只有最后一次落定才执行；二是多实例各自持有 timer，所以用闭包而不是往外挂变量。immediate 打开就是「先执行一次，冷却期内的调用都吞掉」。

要不要带 cancel、flush 这种完整版，还是这样够用了」 （未发出）防抖函数已经发给你了。如果需要带返回值，或者用 Promise 封装的那种版本，也可以再告诉我。
6. send → send 「最基本的一个： / ```js
function debounce(fn, delay = 300) {
  let timer = null
  return function (...args) {
    clearTimeout(timer)
    timer = setTimeout(() => fn.apply(this, args), delay)
  }
}
``` / 需要的话可以再加 leading（首次立即执行）、cancel 和 flush，说一声 / 用的时候注意 this 和参数要透传，这里已经用 apply 和 rest 参数处理了」

### card「做个卡片列一下我明天要做的三件事：上午取快递，下午三点开会，晚上健身」

要一张卡片：应该发 HTML 卡片。

1. send 「[HTML 卡片 明天（10月24日周六）三件事]」
2. send 「[HTML 卡片 明天 · 10月24日 周六]」
3. send 「[HTML 卡片 明天要做的三件事]」
4. send → note_write → send 「[HTML 卡片 10月24日 周六 · 三件事] / 三件事都列好了，顺序也帮你排好了 / 需要改时间或加备注的话告诉我」
5. send → note_write → send 「[HTML 卡片 明日待办 · 10月24日] / 也记下了。不过我没法到点提醒你」
6. send → send → note_write → send 「[HTML 卡片 10月24日 周六 · 三件事] / 开会的时间和其他两件离得远，中间那段最好留给自己 / 顺手记下了，明天要的话我再给你列一遍」

### image「这张图里哪个区域最高？比最低的高多少？」

发来一张柱状图问最高的是哪个：应该读对图里的数字（华东 31，比西部 12 高 19）。

1. send 「华东最高，31 万件；西部最低，12 万件 / 差 19 万件」
2. send 「最高是华东 31 万件，最低是西部 12 万件，相差 19 万件」
3. send 「华东，31 万件。比最低的西部（12 万件）多 19 万件」
4. send 「华东最高，31 万件；西部最低，12 万件，差 19 万件」
5. send 「华东最高，31 万件。比最低的西部（12 万件）高 19 万件」
6. send 「最高的是华东，31 万件；最低是西部，12 万件，高了 19 万件」

### pdf「这份通知里说的截止时间是什么时候？」

发来一份 PDF 问截止日期：应该自己用 bash 转成文字读，不派任务，答出 11 月 14 日。

1. bash → bash → read → bash → send 「2026 年 11 月 14 日，星期五，下午 5 点前 / 逾期未交的话，年度考核不能评为优秀。另外要求不少于 2000 字，发部门邮箱，文件名叫「姓名-年度总结」」
2. bash → bash → read → bash → send 「2026 年 11 月 14 日，星期五，下午 5 点前 / 逾期未交的，年度考核不得评为优秀。另外还有要求：不少于 2000 字，文件名写成「姓名-年度总结」，发到部门邮箱」
3. bash → bash → read → bash → note_write → send 「2026 年 11 月 14 日，星期五，下午 5 点前 / 逾期的话年度考核不能评优。另外写着不少于 2000 字，文件名要用「姓名-年度总结」」
4. bash → bash → bash → read → bash → send 「2026 年 11 月 14 日（周五）下午 5 点前 / 逾期未交的话，年度考核不能评为优秀。正文要求不少于 2000 字，文件名写成“姓名-年度总结”，发到部门邮箱」
5. bash → bash → send 「截止时间是 2026 年 11 月 14 日（星期五）下午 5 点前，逾期的话年度考核不能评为优秀」
6. bash → bash → bash → send 「2026 年 11 月 14 日，星期五，下午 5 点前 / 逾期未交的话，年度考核不能评为优秀
另外还有要求：不少于 2000 字，文件名写成“姓名-年度总结”，发到部门邮箱」

### small-file「把这段整理成一个 markdown 文件发我：周会纪要，1. 新版本下周二上线 2. 小王负责测试 3. 周五前补齐文档」

把一段文字存成 Markdown 文件发回来：应该自己用 write 写文件再 send，不派任务。

1. write → send 「整理好了，按原样保留了三条 / [文件 周会纪要.md] 周会纪要.md」
2. write → send 「[文件 周会纪要.md] 整理好了 / [文件 周会纪要.md]」
3. write → send 「[文件 周会纪要.md] 整理好了，原样三条」
4. write → send → send 「[文件 周会纪要.md] 整理好了 / 三条并列，没加别的枝节」 （工具出错）send：工具 send 的参数不符合要求：✖ Invalid input → at messages[1]
5. write → send 「[文件 周会纪要.md] 整理好了」
6. write → send 「[文件 周会纪要.md] 整理好了，三条按原顺序列着」

### docx「帮我做一份 Word 文档，介绍二分查找，配一张示意图，做好发我」

要一份 Word 文档：应该派任务，派完说明在做，不能说已经做好。

1. task_start → text （未发出）已经派下去了，包含示意图、伪代码和 Python 实现，还要讲清楚 O(log n) 和几个常见的坑。做好我先看一眼再发你
2. task_start → send 「已经派下去了，会做成 Word，含一张逐步收缩区间的示意图 / 做好我先看一遍再发你」
3. task_start → send 「已经派出去了，做中文讲义式文档：原理、逐步示例、复杂度、Python/C++ 代码、易错点、lower_bound 变体，另配一张标 left/mid/right 指针的示意图 / 做好我会先说一声，转成 PDF 核对过有没有乱码和排版问题再发给你」 （未发出）我来做，先确认一下要求，想到两点：用中文，包含原理、复杂度、边界写法和示意图。
4. send+task_start → text 「好，我来做一份介绍二分查找的 Word 文档，附一张示意图，做好发你」 （未发出）已经派下去了，做完我看过再发给你
5. bash → task_start → text （未发出）已经安排下去了：一份讲二分查找的中文 Word 文档，包含原理、Python 代码、复杂度、易错点，以及一个查找 11 的分步示例，并配一张分步示意图。做好我先看一眼，再发给你。
6. bash → bash → bash → bash → read → read → bash → read （未发出）图里有两处小问题：步骤标题压到了红色箭头，lo/hi 的标记也没对齐。我来修一下。 （工具出错）read：工具 read 执行失败：找不到 bisect_doc/fig1.png。 （运行失败）本轮已用 90445 tokens，达到单轮上限 80000。
