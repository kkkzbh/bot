import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COMPACTION_PROMPT, UNFINISHED_TOOL_RESULT } from '../../../src/core/agent/transcript.js';
import type { ModelMessage } from '../../../src/core/model.js';
import {
    ScriptedModel,
    conversationOf,
    createRuntime,
    personSays,
    plainText,
    reply,
    say,
    toolCall,
} from '../fixtures.js';

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-21T12:00:00+08:00'));
});

afterEach(() => {
    vi.useRealTimers();
});

/** 发一条消息并等到运行结束。 */
async function answer(
    runtime: ReturnType<typeof createRuntime>['runtime'],
    text: string,
): Promise<void> {
    personSays(runtime, text);
    await runtime.idle();
}

/** `later` 是否以 `earlier` 的全部消息开头，即提示词缓存的前缀条件。 */
function startsWith(later: readonly ModelMessage[], earlier: readonly ModelMessage[]): boolean {
    return (
        later.length >= earlier.length &&
        earlier.every((message, index) => JSON.stringify(later[index]) === JSON.stringify(message))
    );
}

/** 一段长文本，用来让对话记录超过压缩阈值。 */
const LONG = '这是一段很长的回复。'.repeat(40);

describe('transcript', () => {
    it('starts every request with the whole previous request, across runs', async () => {
        const model = new ScriptedModel().respond(
            say('在'),
            reply(toolCall('note_write', { text: '阿明周五要交报告' })),
            say('记下了'),
            plainText('直接写成了文字'),
            say('好'),
        );
        const { runtime } = createRuntime(model);

        await answer(runtime, '在吗');
        await answer(runtime, '我周五要交报告');
        await answer(runtime, '还有呢');
        await answer(runtime, '嗯');

        expect(model.requests).toHaveLength(5);
        for (let index = 1; index < model.requests.length; index += 1) {
            expect(
                startsWith(model.requests[index]!.messages, model.requests[index - 1]!.messages),
            ).toBe(true);
        }
        expect(conversationOf(model.requests[4]!)).toEqual([
            'user: 在吗',
            'assistant: 在',
            'user: 我周五要交报告',
            'assistant: 记下了',
            'user: 还有呢',
            'assistant: 直接写成了文字',
            'user: 嗯',
        ]);
    });

    it('stamps each received message and opens with a snapshot of the notes', async () => {
        const model = new ScriptedModel().respond(say('在'));
        const { runtime, store } = createRuntime(model);
        store.writeNote({ scope: 'shared', text: '阿明不吃香菜', sourceRunId: null }, Date.now());

        await answer(runtime, '在吗');

        const [system, snapshot, received] = model.requests[0]!.messages;
        expect(system!.role).toBe('system');
        expect(system!.content).not.toContain('2026');
        expect(snapshot).toEqual({
            role: 'user',
            content:
                '<system-reminder>\n你记下的笔记（最近 1 条，更早的用 note_search 查）：\n' +
                '- [2026-10-21] 阿明不吃香菜\n</system-reminder>',
        });
        expect(received).toEqual({ role: 'user', content: '[2026/10/21周三 12:00] 在吗' });
    });

    it('compacts with a summary written on the same prefix, keeping the latest turn', async () => {
        const model = new ScriptedModel().respond(
            say(LONG),
            plainText('聊过一段很长的回复'),
            say('好'),
        );
        const { runtime, store } = createRuntime(model, {
            compaction: { thresholdTokens: 500, keepTokens: 600 },
        });

        await answer(runtime, '在吗');
        await answer(runtime, '继续');

        const [first, compaction, next] = model.requests;
        const compactionMessages = compaction!.messages;
        expect(startsWith(compactionMessages, first!.messages)).toBe(true);
        expect(compactionMessages.at(-1)).toEqual({ role: 'user', content: COMPACTION_PROMPT });
        expect(compaction!.tools).toEqual(first!.tools);
        expect(next!.messages[2]!.content).toContain('聊过一段很长的回复');
        expect(conversationOf(next!)).toEqual(['user: 在吗', `assistant: ${LONG}`, 'user: 继续']);
        expect(store.currentSegment('web')).toMatchObject({ seq: 2, reason: 'compaction' });
        const run = store.listRuns(1)[0]!;
        expect(store.listRunSteps(run.id)[0]).toMatchObject({
            kind: 'compact',
            detail: { kind: 'compact', summary: '聊过一段很长的回复', kept: 3, dropped: 1 },
            error: null,
        });
    });

    it('drops older records when the model gives no summary', async () => {
        const model = new ScriptedModel().respond(
            say(LONG),
            reply(toolCall('note_search', { query: '报告' })),
            say('好'),
        );
        const { runtime, store } = createRuntime(model, {
            compaction: { thresholdTokens: 500, keepTokens: 10 },
        });

        await answer(runtime, '在吗');
        await answer(runtime, '继续');

        expect(store.currentSegment('web')).toMatchObject({ seq: 2, reason: 'truncation' });
        expect(model.requests[2]!.messages[2]!.content).toContain('更早的对话已经省略');
        expect(conversationOf(model.requests[2]!)).toEqual(['user: 继续']);
        const run = store.listRuns(1)[0]!;
        expect(store.listRunSteps(run.id)[0]).toMatchObject({
            kind: 'compact',
            detail: { summary: null, kept: 0 },
            error: { code: 'compact_failed' },
        });
    });

    it('answers tool calls left without a result before the next run', async () => {
        const model = new ScriptedModel().respond(say('在'), say('好'));
        const { runtime, store } = createRuntime(model);
        await answer(runtime, '在吗');
        const segment = store.currentSegment('web')!;
        store.appendTranscript(
            {
                segmentId: segment.id,
                runId: null,
                message: {
                    role: 'assistant',
                    content: null,
                    toolCalls: [{ id: 'crashed', name: 'note_search', arguments: '{}' }],
                },
            },
            Date.now(),
        );

        await answer(runtime, '刚才怎么了');

        expect(model.requests[1]!.messages.slice(-2)).toEqual([
            { role: 'tool', toolCallId: 'crashed', content: UNFINISHED_TOOL_RESULT },
            { role: 'user', content: '[2026/10/21周三 12:00] 刚才怎么了' },
        ]);
    });
});
