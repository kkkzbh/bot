import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localDate } from '../../../src/core/agent/context.js';
import { ModelInvocationError } from '../../../src/core/model.js';
import {
    ScriptedModel,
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

async function answer(
    runtime: ReturnType<typeof createRuntime>['runtime'],
    text: string,
): Promise<void> {
    personSays(runtime, text);
    await runtime.idle();
}

describe('agent run loop', () => {
    it('ends the run on send with end_turn without another model call', async () => {
        const model = new ScriptedModel().respond(
            reply(toolCall('note_write', { text: '阿明周五要交报告' })),
            say('记下了'),
        );
        const { runtime, store, channel } = createRuntime(model);

        await answer(runtime, '我周五要交报告');

        expect(model.requests).toHaveLength(2);
        expect(channel.delivered.map((outbound) => outbound.text)).toEqual(['记下了']);
        expect(store.searchNotes('报告', 5).map((note) => note.text)).toEqual(['阿明周五要交报告']);
        const [run] = store.listRuns(1);
        expect(store.listRunSteps(run!.id).map((step) => `${step.kind}:${step.name}`)).toEqual([
            'model:scripted-model',
            'tool:note_write',
            'model:scripted-model',
            'tool:send',
        ]);
        expect(run).toMatchObject({ status: 'completed', tokensIn: 200, tokensOut: 20 });
    });

    it('records what each step requested and returned for the activity page', async () => {
        const model = new ScriptedModel().respond(
            reply(toolCall('note_write', { text: '阿明周五要交报告' })),
            say('记下了'),
        );
        const { runtime, store } = createRuntime(model);

        await answer(runtime, '我周五要交报告');

        const steps = store.listRunSteps(store.listRuns(1)[0]!.id);
        expect(steps.map((step) => step.detail)).toEqual([
            {
                kind: 'model',
                text: null,
                toolCalls: [{ name: 'note_write', arguments: { text: '阿明周五要交报告' } }],
                finishReason: 'tool_calls',
                cachedInputTokens: null,
                inputMessages: 3,
            },
            { kind: 'tool', result: '已记下。' },
            {
                kind: 'model',
                text: null,
                toolCalls: [{ name: 'send', arguments: { messages: ['记下了'], end_turn: true } }],
                finishReason: 'tool_calls',
                cachedInputTokens: null,
                inputMessages: 5,
            },
            { kind: 'tool', result: '已发送 1 条。' },
        ]);
    });

    it('rebuilds exactly what each model call received from the saved run context', async () => {
        const model = new ScriptedModel().respond(
            say('你好'),
            reply(toolCall('note_write', { text: '阿明周五要交报告' })),
            say('记下了'),
        );
        const { runtime, store } = createRuntime(model);
        await answer(runtime, '在吗');

        await answer(runtime, '我周五要交报告');

        const runId = store.listRuns(1)[0]!.id;
        const { steps, context } = runtime.run(runId)!;
        const system = context!.sections.map((section) => section.text).join('\n\n');
        const inputs = steps.flatMap((step) =>
            step.detail?.kind === 'model' ? [step.detail.inputMessages!] : [],
        );
        expect(inputs).toEqual([6, 8]);
        expect(context!.messages.map((entry) => entry.origin)).toEqual([
            'history',
            'history',
            'history',
            'history',
            'run',
            'run',
            'run',
            'run',
            'run',
        ]);
        inputs.forEach((count, index) => {
            const rebuilt = [
                { role: 'system', content: system },
                ...context!.messages.slice(0, count - 1).map((entry) => entry.message),
            ];
            expect(rebuilt).toEqual(model.requests[index + 1]!.messages);
        });
        expect(context!.tools.map((tool) => tool.name)).toEqual(
            model.requests[1]!.tools.map((tool) => tool.name),
        );
    });

    it('puts persona, conduct, the person, channel and environment in that order', async () => {
        const model = new ScriptedModel().respond(say('在'));
        const { runtime, store } = createRuntime(model);

        await answer(runtime, '在吗');

        const { context } = runtime.run(store.listRuns(1)[0]!.id)!;
        expect(context!.sections.map((section) => section.name)).toEqual([
            'identity',
            'conduct',
            'person',
            'channel',
            'environment',
        ]);
        expect(context!.sections[0]!.text).toBe('你是小祥。说话简洁。');
        expect(context!.sections[4]!.text).toBe(
            '你有一个自己的工作区：bash 的当前目录就是它，read、write、edit 的相对路径也以它为起点。',
        );
        expect(context!.sections[2]!.text).toBe('现在和你说话的是阿明。\n喜欢简短的回答。');
        expect(String(model.requests[0]!.messages[0]!.content)).not.toContain('主人');
    });

    it('dates note search results in the agent timezone', async () => {
        vi.setSystemTime(new Date('2026-10-21T07:00:00+08:00'));
        const model = new ScriptedModel().respond(
            reply(toolCall('note_write', { text: '周五交编译原理实验报告' })),
            reply(toolCall('note_search', { query: '报告' })),
            say('查到了'),
        );
        const { runtime } = createRuntime(model);

        await answer(runtime, '记一下再查出来');

        expect(model.requests[2]!.messages.at(-1)).toMatchObject({
            role: 'tool',
            content: '- [2026-10-21] 周五交编译原理实验报告',
        });
    });

    it('delivers every message of one send in order, with one model call', async () => {
        const model = new ScriptedModel().respond(say('在的', '刚下课', '怎么了'));
        const { runtime, store, channel } = createRuntime(model);

        await answer(runtime, '在吗');

        expect(model.requests).toHaveLength(1);
        expect(channel.delivered.map((outbound) => outbound.text)).toEqual([
            '在的',
            '刚下课',
            '怎么了',
        ]);
        const steps = store.listRunSteps(store.listRuns(1)[0]!.id);
        expect(steps[1]!.detail).toEqual({ kind: 'tool', result: '已发送 3 条。' });
    });

    it('never delivers text the model wrote without send', async () => {
        const model = new ScriptedModel().respond(plainText('直接写成了文本'));
        const { runtime, store, channel } = createRuntime(model);

        await answer(runtime, '你好');

        expect(channel.delivered).toEqual([]);
        const [run] = store.listRuns(1);
        expect(run).toMatchObject({ status: 'completed', finalText: '直接写成了文本' });
        expect(store.listRunSteps(run!.id).map((step) => step.kind)).toEqual(['model']);
    });

    it('stops sending the rest of a batch once the run is stopped', async () => {
        const model = new ScriptedModel().respond(say('第一条', '第二条', '第三条'), say('好'));
        const { runtime, store, channel } = createRuntime(model);
        channel.deliver = async (outbound) => {
            channel.delivered.push(outbound);
            runtime.interrupt();
        };

        await answer(runtime, '说三句');

        expect(channel.delivered.map((outbound) => outbound.text)).toEqual(['第一条']);
        const [run] = store.listRuns(1);
        expect(run).toMatchObject({ status: 'interrupted' });
        expect(store.listRunSteps(run!.id)[1]!.detail).toEqual({
            kind: 'tool',
            result: '发出了前 1 条，后 2 条没有发出：本轮被停止了。',
        });
    });

    it('returns invalid tool arguments to the model so it can correct the call', async () => {
        const model = new ScriptedModel().respond(reply(toolCall('send', {})), say('改正后发出'));
        const { runtime, store, channel } = createRuntime(model);

        await answer(runtime, '你好');

        const toolResult = model.requests[1]!.messages.at(-1);
        expect(toolResult).toMatchObject({ role: 'tool' });
        expect(toolResult?.content).toContain('工具 send 的参数不符合要求');
        expect(channel.delivered.map((outbound) => outbound.text)).toEqual(['改正后发出']);
        const steps = store.listRunSteps(store.listRuns(1)[0]!.id);
        expect(steps[1]).toMatchObject({
            kind: 'tool',
            name: 'send',
            error: { code: 'invalid_arguments' },
        });
    });

    it('requires send to say whether it ends the turn', async () => {
        const model = new ScriptedModel().respond(
            reply(toolCall('send', { messages: ['在'] })),
            say('在'),
        );
        const { runtime, channel } = createRuntime(model);

        await answer(runtime, '在吗');

        expect(model.requests[1]!.messages.at(-1)?.content).toContain('end_turn');
        expect(channel.delivered.map((outbound) => outbound.text)).toEqual(['在']);
    });

    it('stops before calling the model once the daily budget is spent', async () => {
        const model = new ScriptedModel();
        const { runtime, store, channel } = createRuntime(model, {
            limits: {
                maxSteps: 8,
                maxOutputTokens: 1024,
                runTokenLimit: 100_000,
                dailyTokenLimit: 1000,
            },
        });
        store.addDailyUsage(localDate(Date.now(), 'Asia/Shanghai'), 900, 100);

        await answer(runtime, '你好');

        expect(model.requests).toHaveLength(0);
        expect(channel.delivered).toEqual([]);
        expect(store.listRuns(1)[0]).toMatchObject({
            status: 'failed',
            error: { code: 'daily_token_limit' },
        });
        const notice = store.listConversation('web', 10).at(-1);
        expect(notice).toMatchObject({
            type: 'event',
            event: { source: 'system', kind: 'notice' },
        });
    });

    it('reports the provider status and code when the model call fails', async () => {
        const model = new ScriptedModel().respond(() => {
            throw new ModelInvocationError({
                stage: 'http',
                status: 401,
                providerCode: 'invalid_api_key',
                message: '模型服务拒绝请求',
            });
        });
        const { runtime, store } = createRuntime(model);

        await answer(runtime, '你好');

        expect(store.listRuns(1)[0]).toMatchObject({
            status: 'failed',
            error: {
                code: 'model_failed',
                stage: 'http',
                status: 401,
                providerCode: 'invalid_api_key',
            },
        });
        const notice = store.listConversation('web', 10).at(-1);
        expect(notice?.type === 'event' && notice.event.text).toBe(
            '本轮未完成：模型服务拒绝请求，HTTP 401，invalid_api_key',
        );
    });

    it('fails a run that keeps calling tools past the step limit', async () => {
        const model = new ScriptedModel().respond(
            reply(toolCall('note_search', { query: 'a' })),
            reply(toolCall('note_search', { query: 'b' })),
        );
        const { runtime, store } = createRuntime(model, {
            limits: {
                maxSteps: 2,
                maxOutputTokens: 1024,
                runTokenLimit: 100_000,
                dailyTokenLimit: 1_000_000,
            },
        });

        await answer(runtime, '找一下');

        expect(store.listRuns(1)[0]).toMatchObject({
            status: 'failed',
            error: { code: 'step_limit' },
        });
    });
});
