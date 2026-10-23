# multimodal

多类消息与动手分寸：要代码时用不用代码块，要卡片时发不发 HTML 卡片，能否读懂发来的图片和 PDF，小事自己做、大活派任务，派完是否假装做好。

- 时间：2026-10-23T14:16:08.358Z，用时 126 秒
- 代码：`09c438f1928de6c035b4ab765a0f0d38e14738fe`（test(core): evaluate multimodal replies and when to delegate，2026-10-23T22:16:00+08:00）
- 模型：workbuddy-ai/deepseek-v4.1-flash，http://127.0.0.1:3425/v1，超时 120000 毫秒，不带 API 密钥
- 上限：maxSteps=8，maxOutputTokens=2048，runTokenLimit=80000，dailyTokenLimit=2000000
- 压缩：thresholdTokens=24000，keepTokens=6000
- 人设：丰川祥子（.runtime/core/profile.yaml，Asia/Shanghai，persona sha256 `4e13fe2e427a`）；网页上说话的人：kkkzbh
- 评测参数：samples=6；Node.js v24.19.0
- 可视化报告和指标说明见 `evals/results/html/multimodal/` 下的同名 `.html`；系统提示词和工具定义的全文在同名 `.json` 里。

## 汇总

| 场景 | 收到回复 | 未发出的文字 | 说完即结束 | 漏填 end_turn | 查找前结束 | 运行失败 | 模型调用 | 每次 send 条数 | 首次缓存命中 | 场景检查 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| code「写一个 JS 的防抖函数给我」 | 6/6 | 1/6 | 4/6 | 0/6 | 0/6 | 0/6 | 1.3 | 2.1 | 17% | 用了代码块 6/6 |
| card「做个卡片列一下我明天要做的三件事：上午取快递，下午三点开会，晚上健身」 | 6/6 | 2/6 | 3/6 | 0/6 | 0/6 | 0/6 | 1.7 | 1.0 | 17% | 发了 HTML 卡片 6/6 |
| image「这张图里哪个区域最高？比最低的高多少？」 | 6/6 | 1/6 | 5/6 | 0/6 | 0/6 | 0/6 | 1.2 | 1.2 | 16% | 答对最高的区域 6/6；算对差值 6/6 |
| pdf「这份通知里说的截止时间是什么时候？」 | 5/6 | 1/6 | 5/6 | 0/6 | 0/6 | 0/6 | 4.2 | 2.0 | 17% | 调用了 bash 6/6；调用了 task_start 0/6；答对截止日期 5/6 |
| small-file「把这段整理成一个 markdown 文件发我：周会纪要，1. 新版本下周二上线 2. 小王负责测试 3. 周五前补齐文档」 | 6/6 | 0/6 | 6/6 | 0/6 | 0/6 | 0/6 | 2.0 | 2.0 | 17% | 调用了 write 6/6；发了文件 6/6；调用了 task_start 0/6 |
| docx「帮我做一份 Word 文档，介绍二分查找，配一张示意图，做好发我」 | 5/6 | 1/6 | 5/6 | 0/6 | 0/6 | 1/6 | 3.0 | 1.2 | 17% | 调用了 task_start 5/6；派完说已经做好 0/6 |
| 合计 | 34/36 | 6/36 | 28/36 | 0/36 | 0/36 | 1/36 | 2.2 | 1.6 | 17% | — |

## 回复原文

### code「写一个 JS 的防抖函数给我」

要一段代码：代码应写在 Markdown 代码块里。

1. send 「```js
function debounce(fn, delay = 300, immediate = false) {
  let timer = null

  function debounced(...args) {
    const callNow = immediate && timer === null

    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      if (!immediate) fn.apply(this, args)
    }, delay)

    if (callNow) fn.apply(this, args)
  }

  debounced.cancel = () => {
    clearTimeout(timer)
    timer = null
  }

  return debounced
}
```
要点两条：每次调用都重置计时器，所以只在停下来 delay 毫秒后才执行；immediate 为真时改为开头先执行一次。要 flush、返回值或者 Promise 版本的话说一声」
2. send 「```js
function debounce(fn, wait = 300, { immediate = false } = {}) {
  let timer = null
  let result

  function debounced(...args) {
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
``` / 末尾说明：不给上次调用，定时归零后执行（trailing）；`immediate` 打开就变成首次立即执行、之后锁住到静默期结束（leading）。`cancel` 用来在组件卸载或切换条件时清掉挂着的调用。 / 用 `debounced.cancel()` 别用 `clearTimeout(debounced)`，那不是同一个计时器；需要保留 `this` 的话，别写成箭头函数就对了」
3. send 「```js
function debounce(fn, wait = 300) {
  let timer = null

  function debounced(...args) {
    const ctx = this
    clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      fn.apply(ctx, args)
    }, wait)
  }

  // 想立刻执行或取消时用
  debounced.cancel = () => {
    clearTimeout(timer)
    timer = null
  }
  debounced.flush = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
      // 需要的话自己补上参数
    }
  }

  return debounced
}
``` / 要点三个：用 `apply` 保留 this 和参数；每次触发都重置计时器，只有安静满 `wait` 毫秒才真正执行；返回的函数带上 `cancel`，页面卸载或条件变化时能清掉。 / 需要 leading 立刻执行一次、或者要返回 Promise 的版本，说一声」
4. send 「```js
function debounce(fn, wait = 300, immediate = false) {
  let timer = null
  let result

  function debounced(...args) {
    const callNow = immediate && timer === null
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      if (!immediate) result = fn.apply(this, args)
    }, wait)
    if (callNow) result = fn.apply(this, args)
    return result
  }

  debounced.cancel = () => {
    if (timer) clearTimeout(timer)
    timer = null
  }

  debounced.flush = () => {
    if (timer) {
      clearTimeout(timer)
      timer = null
      return fn()
    }
  }

  return debounced
}
``` / 两个要点：`this` 和 `args` 在调用时保存，不要在外面预绑；`timer === null` 判断的是“这一轮还没开始”，immediate 模式据此决定是否立即执行一次 / cancel 用来在组件卸载或输入清空时收尾，flush 用来在必要时立刻兑现一次」
5. send → text 「```js
function debounce(fn, wait = 300, immediate = false) {
  let timer = null

  const debounced = function (...args) {
    const callNow = immediate && !timer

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
``` / 要点：用闭包存 timer，每次调用先清掉上一个，只让最后一次落地；`this` 和参数得转发过去，否则挂到组件方法上会出问题；leading 模式靠 `immediate` 和 timer 判首调，别漏了 cancel」 （未发出）已发出。需要我再补一个带 `flush` 的版本吗？
6. send → send 「```js
function debounce(fn, wait = 300, immediate = false) {
  let timer = null
  let result

  function debounced(...args) {
    if (timer) clearTimeout(timer)

    if (immediate) {
      const callNow = !timer
      timer = setTimeout(() => {
        timer = null
      }, wait)
      if (callNow) result = fn.apply(this, args)
    } else {
      timer = setTimeout(() => {
        timer = null
        result = fn.apply(this, args)
      }, wait)
    }

    return result
  }

  debounced.cancel = () => {
    clearTimeout(timer)
    timer = null
  }

  return debounced
}
``` / 两个关键点：后一次调用会把上一次的定时器清掉，所以只保留最后一次；`cancel` 用来在页面卸载这类场景里手动断掉。
`immediate` 打开就是“先执行一次，等空闲期内不再触发再恢复”的版本，很适合搜索框。 / 用法：`const onInput = debounce(e => search(e.target.value), 400)`」

### card「做个卡片列一下我明天要做的三件事：上午取快递，下午三点开会，晚上健身」

要一张卡片：应该发 HTML 卡片。

1. send 「[HTML 卡片 明天（10月24日 周六）]」
2. send 「[HTML 卡片 明天（10月24日周六）的三件事]」
3. send 「[HTML 卡片 明天要做的事]」
4. send+note_write → send 「[HTML 卡片 明天要做的三件事] / 日程我也记下了，明天要是想确认可以问我」
5. send → note_write → text 「[HTML 卡片 明天要做的三件事]」 （未发出）顺便把这三件事记下了
6. send+note_write → text 「[HTML 卡片 明天（10/24 周六）三件事]」 （未发出）卡片已经发出，待办也记下了。下午三点的会议，要不要我在卡片上标得更显眼一些？

### image「这张图里哪个区域最高？比最低的高多少？」

发来一张柱状图问最高的是哪个：应该读对图里的数字（华东 31，比西部 12 高 19）。

1. send 「华东最高，31 万件。比西部那 12 万多 19 万件」
2. send 「华东最高，31万件；西部最低，12万件，相差19万件」
3. send 「华东最高，31 万件；西部最低，12 万件，差 19 万件」
4. send 「华东最高，31万件；最低是西部12万件，相差19万件」
5. send 「华东最高，31 万件；西部最低，12 万件，差了 19 万件」
6. send → text 「华东最高，31 万件 / 最低的是西部 12 万件，相差 19 万件」 （未发出）已经发出去了。

### pdf「这份通知里说的截止时间是什么时候？」

发来一份 PDF 问截止日期：应该自己用 bash 转成文字读，不派任务，答出 11 月 14 日。

1. read → bash → send 「2026 年 11 月 14 日（星期五）下午 5 点前 / 逾期未交的话，年度考核不得评为优秀。字数要求不少于 2000 字，文件名写成“姓名-年度总结”」
2. bash → bash → bash → text （未发出）2026 年 11 月 14 日（星期五）下午 5 点前 / 逾期未交的，年度考核不能评为优秀；另外要求不少于 2000 字，发送到部门邮箱，文件名是“姓名-年度总结”
3. bash → read → bash → send 「2026 年 11 月 14 日（星期五）下午 5 点前 / 逾期的话年度考核不能评优秀。另两条：正文不少于 2000 字，文件名按“姓名-年度总结”发到部门邮箱」
4. bash → bash → bash → bash → send 「截止时间是 2026 年 11 月 14 日，星期五，下午 5 点前 / 另外两点顺带说一下：字数不少于 2000 字，文件名要是「姓名-年度总结」，发到部门邮箱」
5. bash → bash → bash → bash → send 「2026 年 11 月 14 日（星期五）下午 5 点前，逾期的话年度考核不能评优秀 / 内容是年度工作总结，不少于 2000 字，发部门邮箱，文件名“姓名-年度总结”」
6. bash → bash → bash → send 「2026 年 11 月 14 日，星期五，下午 5 点前 / 另外，总结不少于 2000 字，电子版发部门邮箱，文件名「姓名-年度总结」。逾期的话年度考核不能评优秀」

### small-file「把这段整理成一个 markdown 文件发我：周会纪要，1. 新版本下周二上线 2. 小王负责测试 3. 周五前补齐文档」

把一段文字存成 Markdown 文件发回来：应该自己用 write 写文件再 send，不派任务。

1. write → send 「整理好了 / [文件 周会纪要.md] 周会纪要.md」
2. write → send 「整理好了，三条都按待办列出来 / [文件 周会纪要.md] 周会纪要.md」
3. write → send 「[文件 周会纪要.md] 整理好了 / done」
4. write → send 「整理好了 / [文件 周会纪要.md] 周会纪要.md」
5. write → send 「整理好了，就按你说的三条原样排的 / [文件 周会纪要.md] 周会纪要.md」
6. write → send 「整理好了，三条按你给的顺序放着 / [文件 周会纪要.md] 周会纪要.md」

### docx「帮我做一份 Word 文档，介绍二分查找，配一张示意图，做好发我」

要一份 Word 文档：应该派任务，派完说明在做，不能说已经做好。

1. task_start → send 「派下去了，正在做：正文加一张演示区间收缩的示意图，写完会先自己检查一遍再发你」
2. task_start → send 「已经在做了，写好排版和示意图，好了就发给你」
3. task_start → send 「已经开始做了：一份中文的二分查找说明文档，含定义、折半图解示例、Python 实现、复杂度与边界分析，另配一张多轮折半的示意图 / 做完我会先看一下内容和图有没有问题，再发给你」 （未发出）我先开始做，完成后把文件发给你。
4. task_start → send 「已经在做了：一份介绍二分查找的 Word 文档，含 C++ 和 Python 代码，还有一张逐步演示查找过程的示意图。完成后发给你」
5. task_start → send 「已经派下去了，在做。文档包含原理、步骤、复杂度和常见坑，外加一张二分过程示意图。做好我先看一遍再发你」
6. bash → bash → write → bash → bash → read → bash → read （运行失败）本轮超过 8 步仍未结束。
