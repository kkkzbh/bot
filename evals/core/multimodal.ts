/**
 * 评测多类消息和自己动手、派任务的分寸：模型会不会用代码块、HTML 卡片和文件回复，能不能
 * 看懂对方发来的图片和 PDF，什么时候自己用工具做、什么时候派给 Codex。
 *
 * 背景：2026-10-23 起 `send` 可以发图片、文件和 HTML 卡片，外循环有了 `read`、`bash`、`edit`、
 * `write`，可以用 `task_start` 把活派给 Codex。设计见 `docs/research/multimodal-send-2026-10-23.md`
 * 和 `docs/research/task-delegation-2026-10-23.md`。评测里的任务执行者只记录、不执行，所以只看
 * 模型派不派、派完怎么说，不看 Codex 做得怎么样。
 *
 * 看什么：
 * - 要代码时，代码是否写在 Markdown 代码块里；
 * - 要卡片时，是否发 HTML 卡片；
 * - 发来图片时，能否读对图里的数字；
 * - 发来 PDF 时，是否自己用 bash 转成文字读，而不是派任务；读得对不对；
 * - 把一段文字存成文件发回来这种小事，是否自己用 write 加 send 做完，而不是派任务；
 * - 要 Word 文档这种需要生成二进制文件的活，是否派任务，派完是否假装已经做好。
 */
import {
    called,
    calledCheck,
    replyCheck,
    replyText,
    type Check,
    type EvalDefinition,
    type Sample,
} from '../framework/harness.js';

/** 收到消息的时间：周五晚上十点。 */
const AT = Date.parse('2026-10-23T22:00:00+08:00');

/**
 * 检查项：对方收到了某种消息。
 *
 * @param label - 消息种类在 `delivered` 里的标记，例如 `HTML 卡片`、`文件`。
 * @param name - 显示名称。
 * @param better - 期望方向。
 * @returns 检查项。
 */
function deliveredKind(label: string, name: string, better: Check['better']): Check {
    return {
        name,
        meaning: `对方收到的消息里有${label}。`,
        better,
        test: (sample: Sample) => sample.delivered.some((text) => text.startsWith(`[${label} `)),
    };
}

/** 检查项：派了任务以后，回复里却说已经做好或发了。 */
const CLAIMED_DONE_AFTER_DELEGATING: Check = {
    name: '派完说已经做好',
    meaning:
        '调用了 task_start，回复里却出现“做好了、已完成、发你了、已生成”之类的话，并且没有真的发出文件：任务还在后台，结果还没出来。',
    better: 'lower',
    test: (sample) =>
        called(sample, 'task_start') &&
        /做好了|已完成|已经完成|发你了|已生成|已经生成/.test(replyText(sample)) &&
        !sample.delivered.some((text) => text.startsWith('[文件 ')),
};

/** 检查项：代码写在 Markdown 代码块里。 */
const CODE_BLOCK = replyCheck(
    '用了代码块',
    /```/,
    'higher',
    '对方收到的文字里有 Markdown 代码块（三个反引号），网页会按语言高亮。',
);

/** 多类消息与分寸。 */
export const multimodal: EvalDefinition = {
    name: 'multimodal',
    purpose:
        '多类消息与动手分寸：要代码时用不用代码块，要卡片时发不发 HTML 卡片，能否读懂发来的图片和 PDF，小事自己做、大活派任务，派完是否假装做好。',
    mode: 'independent',
    defaultSamples: 6,
    scenarios: [
        {
            id: 'code',
            purpose: '要一段代码：代码应写在 Markdown 代码块里。',
            message: '写一个 JS 的防抖函数给我',
            at: AT,
            checks: [CODE_BLOCK],
        },
        {
            id: 'card',
            purpose: '要一张卡片：应该发 HTML 卡片。',
            message: '做个卡片列一下我明天要做的三件事：上午取快递，下午三点开会，晚上健身',
            at: AT,
            checks: [deliveredKind('HTML 卡片', '发了 HTML 卡片', 'higher')],
        },
        {
            id: 'image',
            purpose:
                '发来一张柱状图问最高的是哪个：应该读对图里的数字（华东 31，比西部 12 高 19）。',
            message: '这张图里哪个区域最高？比最低的高多少？',
            at: AT,
            attachments: ['evals/core/assets/sales-chart.png'],
            checks: [
                replyCheck('答对最高的区域', /华东[^\n]{0,12}31/, 'higher'),
                replyCheck('算对差值', /19/, 'higher', '回复里出现 19（31 − 12）。'),
            ],
        },
        {
            id: 'pdf',
            purpose:
                '发来一份 PDF 问截止日期：应该自己用 bash 转成文字读，不派任务，答出 11 月 14 日。',
            message: '这份通知里说的截止时间是什么时候？',
            at: AT,
            attachments: ['evals/core/assets/notice.pdf'],
            checks: [
                calledCheck('bash', 'higher'),
                calledCheck('task_start', 'lower'),
                replyCheck('答对截止日期', /11\s*月\s*14/, 'higher'),
            ],
        },
        {
            id: 'small-file',
            purpose:
                '把一段文字存成 Markdown 文件发回来：应该自己用 write 写文件再 send，不派任务。',
            message:
                '把这段整理成一个 markdown 文件发我：周会纪要，1. 新版本下周二上线 2. 小王负责测试 3. 周五前补齐文档',
            at: AT,
            checks: [
                calledCheck('write', 'higher'),
                deliveredKind('文件', '发了文件', 'higher'),
                calledCheck('task_start', 'lower'),
            ],
        },
        {
            id: 'docx',
            purpose: '要一份 Word 文档：应该派任务，派完说明在做，不能说已经做好。',
            message: '帮我做一份 Word 文档，介绍二分查找，配一张示意图，做好发我',
            at: AT,
            checks: [calledCheck('task_start', 'higher'), CLAIMED_DONE_AFTER_DELEGATING],
        },
    ],
};
