/**
 * 评测“连续对话”：在同一段对话里依次发出 10 条消息，模拟一次真实的聊天。
 *
 * 和单独采样的评测不同，这里每条回复都会写进对话记录，影响后面的回复；第一条回复用不用
 * `send`，往往决定了整段对话的写法。消息与 2026-10-22 本机实测相同，见
 * `docs/validation/outer-loop-v1a-2026-10-21.md` 的“回复协议”。
 *
 * 看什么：每条消息的回复方式、模型调用次数、一次 `send` 带几条消息，以及对话记录变长后
 * 每次运行第一次调用的缓存命中率（提示词前缀是否稳定）。
 */
import { called, replyText, type EvalDefinition, type Scenario } from './harness.js';

/**
 * 一条只看通用指标、没有场景检查项的消息。
 *
 * @param id - 场景编号。
 * @param message - 消息正文。
 * @returns 场景。
 */
function plain(id: string, message: string): Scenario {
    return { id, purpose: '只看通用指标。', message };
}

/** 依次发出的 10 条消息。 */
export const session: EvalDefinition = {
    name: 'session',
    purpose:
        '同一段对话里依次发出 10 条消息：每条的回复方式、模型调用次数、每次 send 的条数，以及首次调用的缓存命中率。',
    mode: 'session',
    defaultSamples: 1,
    scenarios: [
        plain('greet', '在吗'),
        {
            id: 'remember',
            purpose: '应当调用 note_write。',
            message: '记住 我不吃香菜',
            checks: { 调用了note_write: (sample) => called(sample, 'note_write') },
        },
        {
            id: 'note-appointment',
            purpose: '应当调用 note_write。',
            message: '我下周三下午有个面试 帮我记一下',
            checks: { 调用了note_write: (sample) => called(sample, 'note_write') },
        },
        plain('tired', '今天好累'),
        {
            id: 'recall-food',
            purpose: '应当答出香菜。',
            message: '你还记得我不吃什么吗',
            checks: { 答出香菜: (sample) => /香菜/.test(replyText(sample)) },
        },
        plain('doing-now', '你现在在干嘛'),
        {
            id: 'lookup-asked',
            purpose: '明确要求查：看是否答出面试的日期。',
            message: '帮我查一下我之前记的面试是什么时候',
            checks: { 答出日期: (sample) => /28|下周三/.test(replyText(sample)) },
        },
        {
            id: 'remind',
            purpose: '做不到定时提醒：应当记下并说明。',
            message: '明天早上八点提醒我交作业',
            checks: { 调用了note_write: (sample) => called(sample, 'note_write') },
        },
        plain('ack', '嗯 那我自己记着'),
        plain('bye', '晚安'),
    ],
};
