import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod/v4';
import { INTERRUPT_MARKER } from '../../../src/core/agent/context.js';
import { defineTool } from '../../../src/core/tools/registry.js';
import {
    ScriptedModel,
    conversationOf,
    createRuntime,
    held,
    ownerSays,
    plainText,
    reply,
    say,
    toolCall,
} from '../fixtures.js';

/**
 * 一个会一直执行到测试放行为止的工具，用来在工具执行期间插入新消息。
 *
 * @returns `tool` 是工具，`release` 放行，`started` 表示工具是否已经开始执行。
 */
function slowTool() {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    let started = false;
    const tool = defineTool({
        name: 'wait',
        description: '等待外部结果',
        parameters: z.object({}),
        async execute() {
            started = true;
            await gate;
            return { content: '外部结果已返回' };
        },
    });
    return { tool, release: () => release(), started: () => started };
}

describe('turn scheduling', () => {
    it('starts a run at once and reads messages that arrive together', async () => {
        const model = new ScriptedModel().respond(say('两件事都记下了'));
        const { runtime, store } = createRuntime(model);

        const first = ownerSays(runtime, '帮我记一下');
        const second = ownerSays(runtime, '明天交报告');
        await runtime.idle();

        expect(model.requests).toHaveLength(1);
        expect(conversationOf(model.requests[0]!)).toEqual([
            'user: 帮我记一下',
            'user: 明天交报告',
        ]);
        const [run] = store.listRuns(10);
        expect(store.getEvent(first.id)?.claimedRunId).toBe(run!.id);
        expect(store.getEvent(second.id)?.claimedRunId).toBe(run!.id);
    });

    it('hands a message sent while tools run to the model after those tools, in the same run', async () => {
        const slow = slowTool();
        const model = new ScriptedModel().respond(
            reply(toolCall('wait', {})),
            say('外部结果和补充都看到了'),
        );
        const { runtime, store, channel } = createRuntime(model, { extraTools: [slow.tool] });

        ownerSays(runtime, '查一下外部结果');
        await vi.waitFor(() => expect(slow.started()).toBe(true));
        const extra = ownerSays(runtime, '顺便看看昨天的');
        expect(store.getEvent(extra.id)?.claimedAt).toBeNull();

        slow.release();
        await runtime.idle();

        const [run] = store.listRuns(10);
        expect(store.listRuns(10)).toHaveLength(1);
        expect(model.requests[1]!.messages.at(-1)).toEqual({
            role: 'user',
            content: '顺便看看昨天的',
        });
        expect(store.listRunSteps(run!.id).map((step) => step.kind)).toEqual([
            'model',
            'tool',
            'steer',
            'model',
            'tool',
        ]);
        expect(store.getEvent(extra.id)?.claimedRunId).toBe(run!.id);
        expect(channel.delivered.map((outbound) => outbound.text)).toEqual([
            '外部结果和补充都看到了',
        ]);
    });

    it('leaves a message for the next run when the model answers without tools', async () => {
        const first = held(plainText('第一条的回答'));
        const model = new ScriptedModel().respond(first.responder, say('第二条的回答'));
        const { runtime, store, channel } = createRuntime(model);

        ownerSays(runtime, '第一条');
        await vi.waitFor(() => expect(model.requests).toHaveLength(1));
        ownerSays(runtime, '第二条');
        first.release();
        await runtime.idle();

        expect(store.listRuns(10).map((run) => run.status)).toEqual(['completed', 'completed']);
        expect(conversationOf(model.requests[1]!)).toEqual([
            'user: 第一条',
            'assistant: 第一条的回答',
            'user: 第二条',
        ]);
        expect(channel.delivered.map((outbound) => outbound.text)).toEqual([
            '第一条的回答',
            '第二条的回答',
        ]);
    });

    it('keeps the run going when a message arrives before send ends the turn', async () => {
        const first = held(say('先回第一条'));
        const model = new ScriptedModel().respond(first.responder, say('再回第二条'));
        const { runtime, store, channel } = createRuntime(model);

        ownerSays(runtime, '第一条');
        await vi.waitFor(() => expect(model.requests).toHaveLength(1));
        ownerSays(runtime, '第二条');
        first.release();
        await runtime.idle();

        expect(store.listRuns(10)).toHaveLength(1);
        expect(model.requests[1]!.messages.at(-1)).toEqual({ role: 'user', content: '第二条' });
        expect(channel.delivered.map((outbound) => outbound.text)).toEqual([
            '先回第一条',
            '再回第二条',
        ]);
    });

    it('stops the run when the owner interrupts and keeps what was already done', async () => {
        const second = held(say('不会发出'));
        const model = new ScriptedModel().respond(
            reply(toolCall('send', { text: '先说一句' })),
            second.responder,
            say('好的'),
        );
        const { runtime, store, channel } = createRuntime(model);

        ownerSays(runtime, '帮我写个总结');
        await vi.waitFor(() => expect(model.requests).toHaveLength(2));
        expect(runtime.interrupt()).toBe(true);
        await runtime.idle();

        const [run] = store.listRuns(10);
        expect(run).toMatchObject({
            status: 'interrupted',
            error: { code: 'owner_interrupt' },
        });
        expect(store.listRunSteps(run!.id).map((step) => step.kind)).toEqual(['model', 'tool']);
        expect(channel.delivered.map((outbound) => outbound.text)).toEqual(['先说一句']);
        const notices = store
            .listConversation('web', 10)
            .filter((item) => item.type === 'event' && item.event.kind === 'interrupt');
        expect(notices).toHaveLength(1);

        ownerSays(runtime, '算了，换个话题');
        await runtime.idle();

        expect(conversationOf(model.requests[2]!)).toEqual([
            'user: 帮我写个总结',
            'assistant: 先说一句',
            `user: ${INTERRUPT_MARKER}`,
            'user: 算了，换个话题',
        ]);
    });

    it('runs the messages still unread after the owner interrupts', async () => {
        const first = held(say('不会发出'));
        const model = new ScriptedModel().respond(first.responder, say('回答第二条'));
        const { runtime, store, channel } = createRuntime(model);

        ownerSays(runtime, '第一条');
        await vi.waitFor(() => expect(model.requests).toHaveLength(1));
        ownerSays(runtime, '第二条');
        runtime.interrupt();
        await runtime.idle();

        expect(store.listRuns(10).map((run) => run.status)).toEqual(['completed', 'interrupted']);
        expect(channel.delivered.map((outbound) => outbound.text)).toEqual(['回答第二条']);
        expect(conversationOf(model.requests[1]!)).toEqual([
            'user: 第一条',
            `user: ${INTERRUPT_MARKER}`,
            'user: 第二条',
        ]);
    });

    it('reports that nothing was stopped when no run is active', () => {
        const { runtime } = createRuntime(new ScriptedModel());

        expect(runtime.interrupt()).toBe(false);
    });

    it('records an active run as interrupted by shutdown when the runtime stops', async () => {
        const pending = held(say('不会发出'));
        const model = new ScriptedModel().respond(pending.responder);
        const { runtime, store, channel } = createRuntime(model);

        ownerSays(runtime, '在吗');
        await vi.waitFor(() => expect(model.requests).toHaveLength(1));
        await runtime.stop();

        expect(channel.delivered).toEqual([]);
        expect(store.listRuns(10)).toMatchObject([
            { status: 'interrupted', error: { code: 'shutdown' } },
        ]);
        expect(
            store
                .listConversation('web', 10)
                .some((item) => item.type === 'event' && item.event.kind === 'interrupt'),
        ).toBe(false);
    });

    it('accepts a resent message once', async () => {
        const model = new ScriptedModel().respond(say('收到'));
        const { runtime, store } = createRuntime(model);

        const first = runtime.receiveOwnerMessage({
            channel: 'web',
            text: '你好',
            clientMessageId: 'same',
        });
        const again = runtime.receiveOwnerMessage({
            channel: 'web',
            text: '你好',
            clientMessageId: 'same',
        });
        await runtime.idle();

        expect(again.id).toBe(first.id);
        expect(store.listRuns(10)).toHaveLength(1);
        expect(model.requests).toHaveLength(1);
    });
});
