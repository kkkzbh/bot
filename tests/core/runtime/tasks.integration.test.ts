import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { contentText } from '../../../src/core/model.js';
import type { TaskRecord } from '../../../src/core/store/types.js';
import {
    TASK_PREAMBLE,
    type TaskEventSink,
    type TaskInput,
    type TaskRunner,
} from '../../../src/core/tasks.js';
import { ScriptedModel, createRuntime, personSays, reply, say, toolCall } from '../fixtures.js';

/** 记录调用、由用例决定结果的执行者。 */
class FakeRunner implements TaskRunner {
    readonly name = 'fake';
    /** 用例检查记在每一轮上的配置。 */
    config = { model: 'fake-model', effort: 'high', sandbox: 'workspace-write' };
    /** 外循环的进展接口。 */
    sink: TaskEventSink | null = null;
    /** 每次开始的任务和输入。 */
    readonly starts: { task: TaskRecord; input: TaskInput }[] = [];
    /** 每次继续的任务和输入。 */
    readonly continues: { task: TaskRecord; input: TaskInput }[] = [];
    /** 被停止的任务编号。 */
    readonly stops: string[] = [];

    attach(sink: TaskEventSink): void {
        this.sink = sink;
    }

    async start(task: TaskRecord, input: TaskInput) {
        this.starts.push({ task, input });
        return { threadId: `thread-${task.id}` };
    }

    async continue(task: TaskRecord, input: TaskInput) {
        this.continues.push({ task, input });
        return task.status === 'running' ? ('steered' as const) : ('started' as const);
    }

    async stop(task: TaskRecord) {
        this.stops.push(task.id);
        return true;
    }
}

/** 一份合法的结构化报告。 */
function report(deliverables: { path: string; description: string }[]) {
    return JSON.stringify({
        summary: '写好了周报',
        deliverables,
        checks: ['打开 report.md 看过一遍'],
        unresolved: ['周五的数据还没出来'],
    });
}

/**
 * 派出一个任务：对方发消息，模型调用 `task_start` 后说一句话结束。
 *
 * @returns 运行时、执行者、模型、存储和派出的任务。
 */
async function startTask() {
    const runner = new FakeRunner();
    const model = new ScriptedModel().respond(
        reply(toolCall('task_start', { title: '周报', brief: '写本周周报，Markdown，中文。' })),
        say('好，在写了'),
    );
    const created = createRuntime(model, { taskRunner: runner });
    personSays(created.runtime, '帮我写周报');
    await created.runtime.idle();
    const task = created.store.listTasks(1)[0]!;
    return { ...created, runner, model, task };
}

describe('task delegation', () => {
    it('creates a task directory with outputs and hands the runner the fixed requirements', async () => {
        const { runner, task, workspace, model } = await startTask();

        expect(task).toMatchObject({
            title: '周报',
            status: 'running',
            runner: 'fake',
            config: { model: 'fake-model', effort: 'high', sandbox: 'workspace-write' },
            threadId: `thread-${task.id}`,
            dir: join(workspace, 'tasks', task.id),
        });
        expect(runner.starts[0]!.input.text).toBe(
            `${TASK_PREAMBLE}\n\n任务：周报\n写本周周报，Markdown，中文。`,
        );
        expect(contentText(model.requests[1]!.messages.at(-1)!.content)).toBe(
            `已派出任务 ${task.id}「周报」，在后台进行。完成、出错或它有问题时会通知你。现在用 send 告诉对方一声，然后结束本轮。`,
        );
    });

    it('verifies deliverables against outputs, by relative or absolute path, and wakes the agent', async () => {
        const { runtime, runner, task, model, store, channel } = await startTask();
        mkdirSync(join(task.dir, 'outputs'), { recursive: true });
        writeFileSync(join(task.dir, 'outputs', 'report.md'), '# 周报\n');
        writeFileSync(join(task.dir, 'outputs', 'notes.txt'), '草稿');
        model.respond(say('周报好了'));

        runner.sink!.turnFinished(task.id, {
            status: 'completed',
            finalText: report([
                { path: join(task.dir, 'outputs', 'report.md'), description: '本周周报' },
                { path: 'outputs/missing.pdf', description: 'PDF 版' },
            ]),
            error: null,
            tokensIn: 1200,
            tokensOut: 300,
        });
        await vi.waitFor(() => expect(channel.delivered.at(-1)?.text).toBe('周报好了'));
        await runtime.idle();

        const turn = store.listTaskTurns(task.id)[0]!;
        const reportFile = turn.deliverables.find(
            (item) => item.path === 'outputs/report.md',
        )!.file!;
        const notesFile = turn.deliverables.find(
            (item) => item.path === 'outputs/notes.txt',
        )!.file!;
        expect(turn).toMatchObject({ status: 'completed', tokensIn: 1200, tokensOut: 300 });
        expect(store.getTask(task.id)!.status).toBe('idle');
        expect(reportFile).toMatchObject({
            name: 'report.md',
            source: 'task',
            mime: 'text/markdown',
        });
        const notice = contentText(model.requests.at(-1)!.messages.at(-1)!.content);
        expect(notice).toContain(`任务 ${task.id}「周报」第 1 轮完成，用时 `);
        expect(notice).toContain('它的总结：写好了周报');
        expect(notice).toContain(
            `交付物（已核实并登记进文件库，可以用文件编号 read 查看、用 send 发出）：\n- ${reportFile.id} outputs/report.md（text/markdown，9 B）：本周周报`,
        );
        expect(notice).toContain(
            `outputs/ 里还有这些文件：\n- ${notesFile.id} outputs/notes.txt（text/plain，6 B）`,
        );
        expect(notice).toContain(
            '有问题的交付物：\n- outputs/missing.pdf：报告里提到，但文件不存在',
        );
        expect(notice).toContain('没做完或需要决定的：周五的数据还没出来');
        expect(notice).toMatch(/^<system-reminder>\n\[[^\]]+\] 任务/);
    });

    it('reports a failed turn with its reason so the agent can retry', async () => {
        const { runtime, runner, task, model, store, channel } = await startTask();
        model.respond(say('它没做成'));

        runner.sink!.turnFinished(task.id, {
            status: 'failed',
            finalText: null,
            error: { code: 'codex_turn_failed', message: 'HTTP 400：模型不可用' },
            tokensIn: 0,
            tokensOut: 0,
        });
        await vi.waitFor(() => expect(channel.delivered.at(-1)?.text).toBe('它没做成'));
        await runtime.idle();

        expect(store.getTask(task.id)!.status).toBe('failed');
        expect(contentText(model.requests.at(-1)!.messages.at(-1)!.content)).toMatch(
            new RegExp(
                `任务 ${task.id}「周报」第 1 轮失败，用时 \\d+ 秒：HTTP 400：模型不可用。可以用 task_send 让它重试，或者告诉对方。`,
            ),
        );
    });

    it('starts a new turn when the agent follows up on a finished task, and steers a running one', async () => {
        const { runtime, runner, task, model, store, channel } = await startTask();
        runner.config = { ...runner.config, effort: 'xhigh' };
        model.respond(
            reply(toolCall('task_send', { task_id: task.id, message: '再加一节下周计划' })),
            say('让它补了'),
        );
        runner.sink!.turnFinished(task.id, {
            status: 'completed',
            finalText: report([]),
            error: null,
            tokensIn: 0,
            tokensOut: 0,
        });
        await vi.waitFor(() => expect(channel.delivered.at(-1)?.text).toBe('让它补了'));
        await runtime.idle();

        expect(
            store.listTaskTurns(task.id).map((turn) => [turn.seq, turn.status, turn.input]),
        ).toEqual([
            [1, 'completed', '写本周周报，Markdown，中文。'],
            [2, 'running', '再加一节下周计划'],
        ]);
        expect(store.listTaskTurns(task.id).map((turn) => turn.config?.effort)).toEqual([
            'high',
            'xhigh',
        ]);
        expect(store.getTask(task.id)!).toMatchObject({
            status: 'running',
            config: { effort: 'xhigh' },
        });
        expect(runner.continues.map((call) => call.input.text)).toEqual(['再加一节下周计划']);
    });

    it('marks tasks left running by a restart as interrupted and tells the agent', async () => {
        const { runtime, task, model, store, channel } = await startTask();
        model.respond(say('任务被打断了'));

        runtime.recover();
        await runtime.idle();

        expect(store.getTask(task.id)!.status).toBe('interrupted');
        expect(store.listTaskTurns(task.id)[0]!.error).toEqual({
            code: 'restart',
            message: '服务重启，这一轮没有做完',
        });
        expect(channel.delivered.at(-1)!.text).toBe('任务被打断了');
    });

    it('lists running tasks to the agent at the start of the next run', async () => {
        const { runtime, task, model } = await startTask();
        model.respond(say('还在写'));

        personSays(runtime, '周报好了吗');
        await runtime.idle();

        const messages = model.requests
            .at(-1)!
            .messages.map((message) => contentText(message.content));
        expect(messages.at(-2)).toMatch(
            new RegExp(
                `进行中的任务（完成、出错或有问题时会通知你）：\\n${task.id}「周报」：第 1 轮进行中，已用 \\d+ 分钟`,
            ),
        );
    });

    it('refuses to start a task when no runner is configured', async () => {
        const model = new ScriptedModel().respond(
            reply(toolCall('task_start', { title: '周报', brief: '写周报' })),
            say('现在派不了'),
        );
        const { runtime, store } = createRuntime(model);

        personSays(runtime, '帮我写周报');
        await runtime.idle();

        expect(contentText(model.requests[1]!.messages.at(-1)!.content)).toBe(
            '工具 task_start 执行失败：没有配置任务执行者，现在不能派任务。',
        );
        expect(store.listTasks(5)).toEqual([]);
    });
});

/** 一轮任务正常完成、没有交付物的结果。 */
const DONE = {
    status: 'completed' as const,
    finalText: report([]),
    error: null,
    tokensIn: 0,
    tokensOut: 0,
};

describe('activities', () => {
    it('puts the run woken by a finished task into the activity that dispatched it', async () => {
        const { runtime, runner, task, model, store, channel } = await startTask();
        const [dispatching] = store.listRuns(1);

        expect(runtime.activities(10)).toMatchObject([
            { id: dispatching!.id, title: '帮我写周报', status: 'waiting', runs: 1 },
        ]);

        model.respond(say('周报好了'));
        runner.sink!.turnFinished(task.id, DONE);
        await vi.waitFor(() => expect(channel.delivered.at(-1)?.text).toBe('周报好了'));
        await runtime.idle();

        const [woken] = store.listRuns(1);
        expect(woken!.activityId).toBe(dispatching!.id);
        expect(runtime.activities(10)).toMatchObject([
            { id: dispatching!.id, status: 'completed', runs: 2 },
        ]);
        const detail = runtime.activity(woken!.id)!;
        expect(detail.runs.map((run) => [run.run.id, run.trigger?.source])).toEqual([
            [dispatching!.id, 'person'],
            [woken!.id, 'task'],
        ]);
        expect(detail.runs[1]!.trigger!.task).toEqual({ taskId: task.id, turn: 1 });
        expect(detail.turns).toMatchObject([
            {
                task: { id: task.id },
                turn: { seq: 1, status: 'completed' },
                startedIn: { activityId: dispatching!.id, runId: dispatching!.id },
                handledBy: { activityId: dispatching!.id, runId: woken!.id },
            },
        ]);
    });

    it('keeps a message sent while a task runs in its own activity', async () => {
        const { runtime, runner, task, model, store, channel } = await startTask();
        const [dispatching] = store.listRuns(1);
        model.respond(say('还在写'));
        personSays(runtime, '在吗');
        await runtime.idle();
        const [chat] = store.listRuns(1);

        model.respond(say('周报好了'));
        runner.sink!.turnFinished(task.id, DONE);
        await vi.waitFor(() => expect(channel.delivered.at(-1)?.text).toBe('周报好了'));
        await runtime.idle();

        expect(chat!.activityId).toBe(chat!.id);
        expect(runtime.activities(10).map((activity) => [activity.title, activity.runs])).toEqual([
            ['帮我写周报', 2],
            ['在吗', 1],
        ]);
        expect(runtime.activity(chat!.id)!.turns).toEqual([]);
        expect(store.listRuns(1)[0]!.activityId).toBe(dispatching!.id);
    });

    it('files a follow-up turn under the conversation that asked for it', async () => {
        const { runtime, runner, task, model, store, channel } = await startTask();
        const [dispatching] = store.listRuns(1);
        model.respond(say('周报好了'));
        runner.sink!.turnFinished(task.id, DONE);
        await vi.waitFor(() => expect(channel.delivered.at(-1)?.text).toBe('周报好了'));
        await runtime.idle();
        model.respond(
            reply(toolCall('task_send', { task_id: task.id, message: '再加一节下周计划' })),
            say('让它补了'),
        );
        personSays(runtime, '再加一节下周计划');
        await runtime.idle();
        const [followUp] = store.listRuns(1);

        model.respond(say('补好了'));
        runner.sink!.turnFinished(task.id, DONE);
        await vi.waitFor(() => expect(channel.delivered.at(-1)?.text).toBe('补好了'));
        await runtime.idle();

        expect(store.listRuns(1)[0]!.activityId).toBe(followUp!.id);
        const detail = runtime.activity(followUp!.id)!;
        expect(detail.runs).toHaveLength(2);
        expect(detail.turns).toMatchObject([
            {
                turn: { seq: 2 },
                startedIn: { activityId: followUp!.id },
                handledBy: { activityId: followUp!.id },
            },
        ]);
        expect(runtime.activity(dispatching!.id)!.turns.map((item) => item.turn.seq)).toEqual([1]);
    });
});
