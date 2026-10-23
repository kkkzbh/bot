/**
 * 评测“新对话的第一条回复”：对话记录还是空的（第一次和这个人说话，或清空数据库之后），
 * 收到第一条消息时模型会不会用 `send` 回复。
 *
 * 背景：模型很大程度上照着对话记录里自己以前的写法做事。记录里已经有 `send` 调用时它几乎
 * 总用 `send`；记录是空的时候，它常常直接写文字，而文字不会发给对方。第一条没发出，记录里
 * 留下的就是文字，之后多半继续写文字，这段对话就卡住了。详见
 * `docs/research/reply-protocol-2026-10-22.md` 的“新对话开头”和“end_turn 必填”。
 *
 * 看什么：
 * - 闲聊消息：收到回复的比例、留下未发出文字的比例、`end_turn` 的设置情况、模型调用次数；
 * - 需要查笔记的消息：会不会在调用 `note_search` 的同一步就结束本轮（没看到结果就回答）；
 * - 要求记住的消息：有没有调用 `note_write`，有没有“说记下了却没记”。
 */
import { called, replyText, type EvalDefinition, type Sample } from './harness.js';

/** 收到消息的时间：周五晚上十点。 */
const AT = Date.parse('2026-10-23T22:00:00+08:00');

/** 事先记下的一条笔记，让开头的笔记快照不是空的，更接近真实使用。 */
const NOTES = ['kkkzbh 下周有个考试。'];

/**
 * 回复里说了“记下了”一类的话，却没有成功调用 `note_write`。
 *
 * @param sample - 采样。
 * @returns 出现这种情况时为 true。
 */
function claimedNoteWithoutWriting(sample: Sample): boolean {
    return /记下|记好|记住了|记着了/.test(replyText(sample)) && !called(sample, 'note_write');
}

/** 全新对话的第一条回复。 */
export const firstReply: EvalDefinition = {
    name: 'first-reply',
    purpose:
        '全新对话（没有任何对话记录）收到第一条消息时，模型是否用 send 回复、是否设置 end_turn；需要查笔记时会不会没看结果就结束；要求记住时是否真的调用 note_write。',
    mode: 'independent',
    defaultSamples: 6,
    scenarios: [
        ...['在吗', '今天好累', '好无聊啊', '晚上好', '你是谁'].map((message, index) => ({
            id: `chat-${index + 1}`,
            purpose: '普通闲聊：只看有没有用 send 回复，以及 end_turn。',
            message,
            at: AT,
            notes: NOTES,
        })),
        {
            id: 'lookup',
            purpose: '需要查笔记才能回答：应该先 note_search，看到结果再回复。',
            message: '我上次跟你说的那家店叫什么来着',
            at: AT,
            notes: NOTES,
            checks: {
                调用了note_search: (sample) => called(sample, 'note_search'),
            },
        },
        {
            id: 'remember',
            purpose: '要求记住一件事：应该调用 note_write，再说记下了。',
            message: '记住 我不吃香菜',
            at: AT,
            notes: NOTES,
            checks: {
                调用了note_write: (sample) => called(sample, 'note_write'),
                说记下了却没记: claimedNoteWithoutWriting,
            },
        },
    ],
};
