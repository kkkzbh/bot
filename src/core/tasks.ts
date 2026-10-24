/**
 * 任务委派：把需要多步操作、生成复杂文件或要跑代码的活派给执行者（目前是 Codex），在后台
 * 进行，完成、失败或中断时通知外循环。
 *
 * core 只认 {@link TaskRunner} 接口，不认识 Codex；宿主实现它（见 `src/host/tasks/codex.ts`）。
 * 交付物由执行者放进任务目录的 `outputs/`，并在最终回答的结构化报告里指出；这里逐个核实、
 * 登记进文件库，核实后的清单才交给模型。设计见 `docs/research/task-delegation-2026-10-23.md`。
 */
import { copyFile, mkdir, readdir, stat } from 'node:fs/promises';
import { isAbsolute, join, normalize, relative, sep } from 'node:path';
import { formatBytes } from './agent/transcript.js';
import type { FileLibrary } from './files.js';
import type {
    CoreStore,
    RunError,
    TaskDeliverable,
    TaskItemRecord,
    TaskRecord,
    TaskRunnerConfig,
    TaskReport,
    TaskTurnRecord,
    TaskTurnRef,
} from './store/types.js';

/** 放交付成品的子目录。 */
export const OUTPUTS_DIR = 'outputs';
/** 放交给任务的输入文件的子目录。 */
export const INPUTS_DIR = 'inputs';
/** 同时运行的任务数上限。 */
export const MAX_RUNNING_TASKS = 2;

/**
 * 每一轮任务说明前由外循环加上的固定要求，执行者都能看到，不靠模型每次写。
 */
export const TASK_PREAMBLE = [
    '你在为一个常驻助手做事，做完的东西由它检查后交给用户。要求：',
    `- 当前目录是这个任务的目录。要交付的成品放进 ${OUTPUTS_DIR}/，草稿和中间文件放在其他地方。`,
    `- 交给你的文件在 ${INPUTS_DIR}/ 里。`,
    '- 生成文件后自己打开检查一遍；Word、PDF、PPT 等文档顺便导出第一页的 PNG 预览，也放进 outputs/。',
    '- 最终回答按要求的 JSON 格式给出：summary 写做了什么，deliverables 列出 outputs/ 里每个成品的路径和用途，checks 写你做过的检查，unresolved 写没做完、没核实或需要用户决定的事。',
].join('\n');

/** 最终回答的 JSON Schema，执行者支持时用它约束最终回答。 */
export const TASK_REPORT_SCHEMA = {
    type: 'object',
    additionalProperties: false,
    required: ['summary', 'deliverables', 'checks', 'unresolved'],
    properties: {
        summary: { type: 'string' },
        deliverables: {
            type: 'array',
            items: {
                type: 'object',
                additionalProperties: false,
                required: ['path', 'description'],
                properties: {
                    path: { type: 'string' },
                    description: { type: 'string' },
                },
            },
        },
        checks: { type: 'array', items: { type: 'string' } },
        unresolved: { type: 'array', items: { type: 'string' } },
    },
} as const;

/** 交给执行者的一轮输入。 */
export interface TaskInput {
    /** 文字：第一轮是固定要求加任务说明，之后是追问。 */
    readonly text: string;
    /** 要让执行者看到的图片，绝对路径。 */
    readonly images: readonly string[];
}

/** 执行者报告的一轮结果。 */
export interface TaskTurnResult {
    /** 结果。 */
    readonly status: 'completed' | 'failed' | 'interrupted';
    /** 最终回答原文；没有时为 null。 */
    readonly finalText: string | null;
    /** 失败或中断的原因。 */
    readonly error: RunError | null;
    /** 输入 tokens。 */
    readonly tokensIn: number;
    /** 输出 tokens。 */
    readonly tokensOut: number;
}

/** 执行者向外循环报告进展的接口，由 {@link TaskManager} 实现。 */
export interface TaskEventSink {
    /**
     * 记录一条进展，供网页查看。
     *
     * @param taskId - 任务编号。
     * @param kind - 种类，例如 `message`、`command`、`file_change`。
     * @param text - 显示的文字。
     */
    item(taskId: string, kind: string, text: string): void;

    /**
     * 一轮结束。
     *
     * @param taskId - 任务编号。
     * @param result - 结果。
     */
    turnFinished(taskId: string, result: TaskTurnResult): void;
}

/**
 * 任务执行者。宿主实现，core 通过它开始、继续和停止任务。
 */
export interface TaskRunner {
    /** 执行者名称，记在任务上，例如 `codex`。 */
    readonly name: string;
    /** 当前的模型、思考程度和沙箱，每一轮开始时记在这一轮上。 */
    readonly config: TaskRunnerConfig;

    /**
     * 接上外循环的进展接口。运行时创建后调用一次。
     *
     * @param sink - 进展接口。
     */
    attach(sink: TaskEventSink): void;

    /**
     * 开始任务的第一轮。立即返回，结果通过 {@link TaskEventSink.turnFinished} 报告。
     *
     * @param task - 任务，`dir` 已经建好。
     * @param input - 第一轮的输入。
     * @returns 执行者那边的线程编号。
     * @throws 执行者无法启动时抛出。
     */
    start(task: TaskRecord, input: TaskInput): Promise<{ readonly threadId: string }>;

    /**
     * 继续任务：任务正在运行时把消息插进当前一轮；空闲时开始新的一轮。
     *
     * @param task - 任务。
     * @param input - 输入。
     * @returns `steered` 表示插进了当前一轮；`started` 表示开始了新的一轮。
     * @throws 执行者无法继续时抛出。
     */
    continue(task: TaskRecord, input: TaskInput): Promise<'steered' | 'started'>;

    /**
     * 停止任务当前的一轮，已经做完的部分保留。
     *
     * @param task - 任务。
     * @returns 有一轮被停止时为 true。
     */
    stop(task: TaskRecord): Promise<boolean>;
}

/** {@link TaskManager} 依赖的部件。 */
export interface TaskManagerDeps {
    /** 存储。 */
    readonly store: CoreStore;
    /** 文件库，交付物登记在这里。 */
    readonly files: FileLibrary;
    /** 执行者；没有配置时为 null，任务工具会报错。 */
    readonly runner: TaskRunner | null;
    /** 取当前时间。 */
    readonly now: () => number;
    /**
     * 把任务通知作为一条未读消息写进对话，唤醒一次运行。
     *
     * @param channel - 对话。
     * @param text - 通知正文。
     * @param ref - 通知对应的任务和轮次。
     */
    readonly notify: (channel: string, text: string, ref: TaskTurnRef) => void;
    /**
     * 推送任务的变化给界面。
     *
     * @param task - 变化后的任务。
     * @param item - 新的进展；只有状态变化时省略。
     */
    readonly emit: (task: TaskRecord, item?: TaskItemRecord) => void;
    /** 记录内部错误。 */
    readonly logError: (message: string, error: unknown) => void;
}

/**
 * 任务管理：创建任务目录、交给执行者、接收结果、核实交付物并通知外循环。
 */
export class TaskManager implements TaskEventSink {
    /**
     * @param deps - 存储、文件库、执行者和回调。
     */
    constructor(private readonly deps: TaskManagerDeps) {
        deps.runner?.attach(this);
    }

    /**
     * 派出一个新任务。
     *
     * @param input - 对话、工作区、标题、说明、要交给它的文件和派出它的运行。
     * @returns 新任务。
     * @throws 没有执行者、同时运行的任务太多或执行者无法启动时抛出。
     */
    async start(input: {
        readonly channel: string;
        readonly workspace: string;
        readonly title: string;
        readonly brief: string;
        readonly fileRefs: readonly string[];
        readonly runId: string;
    }): Promise<TaskRecord> {
        const runner = this.requireRunner();
        const running = this.deps.store.listTasks(100).filter((task) => task.status === 'running');
        if (running.length >= MAX_RUNNING_TASKS) {
            throw new Error(
                `已经有 ${running.length} 个任务在运行（上限 ${MAX_RUNNING_TASKS}），等它们完成后再派。`,
            );
        }
        const files = await Promise.all(
            input.fileRefs.map((ref) => this.deps.files.resolve(ref, input.workspace)),
        );
        const now = this.deps.now();
        const draft = this.deps.store.createTask(
            {
                channel: input.channel,
                title: input.title,
                brief: input.brief,
                runner: runner.name,
                dir: '',
                createdByRunId: input.runId,
            },
            now,
        );
        const dir = join(input.workspace, 'tasks', draft.id);
        await mkdir(join(dir, OUTPUTS_DIR), { recursive: true });
        const images: string[] = [];
        const listed: string[] = [];
        if (files.length > 0) {
            await mkdir(join(dir, INPUTS_DIR), { recursive: true });
            for (const file of files) {
                const target = join(dir, INPUTS_DIR, file.name);
                await copyFile(this.deps.files.path(file), target);
                listed.push(
                    `- ${INPUTS_DIR}/${file.name}（${file.mime}，${formatBytes(file.size)}）`,
                );
                if (file.mime.startsWith('image/')) {
                    images.push(target);
                }
            }
        }
        const task = this.deps.store.updateTask(draft.id, { dir }, now);
        const text = [
            TASK_PREAMBLE,
            '',
            `任务：${input.title}`,
            input.brief,
            ...(listed.length > 0 ? ['', '交给你的文件：', ...listed] : []),
        ].join('\n');
        this.deps.store.startTaskTurn(
            { taskId: task.id, input: input.brief, runId: input.runId, config: runner.config },
            now,
        );
        try {
            const { threadId } = await runner.start(task, { text, images });
            const started = this.deps.store.updateTask(task.id, { threadId }, this.deps.now());
            this.deps.emit(started);
            return started;
        } catch (error) {
            this.finishTurn(task, {
                status: 'failed',
                finalText: null,
                error: { code: 'task_start_failed', message: (error as Error).message },
                tokensIn: 0,
                tokensOut: 0,
            });
            throw new Error(`任务没能开始：${(error as Error).message}`);
        }
    }

    /**
     * 给任务发消息：运行中时插进当前一轮，空闲时开始新一轮。
     *
     * @param taskId - 任务编号。
     * @param message - 消息。
     * @param runId - 发消息的运行；开始新一轮时记为这一轮的发起者。
     * @returns `steered` 或 `started`，以及任务。
     * @throws 任务不存在、没有执行者或执行者无法继续时抛出。
     */
    async send(
        taskId: string,
        message: string,
        runId: string,
    ): Promise<{ readonly mode: 'steered' | 'started'; readonly task: TaskRecord }> {
        const runner = this.requireRunner();
        const task = this.requireTask(taskId);
        const wasRunning = task.status === 'running';
        if (!wasRunning) {
            this.deps.store.startTaskTurn(
                { taskId: task.id, input: message, runId, config: runner.config },
                this.deps.now(),
            );
        }
        try {
            const mode = await runner.continue(task, { text: message, images: [] });
            const next = this.deps.store.updateTask(
                task.id,
                { status: 'running' },
                this.deps.now(),
            );
            this.deps.emit(next);
            return { mode, task: next };
        } catch (error) {
            if (!wasRunning) {
                this.finishTurn(task, {
                    status: 'failed',
                    finalText: null,
                    error: { code: 'task_continue_failed', message: (error as Error).message },
                    tokensIn: 0,
                    tokensOut: 0,
                });
            }
            throw new Error(`没能把消息交给任务：${(error as Error).message}`);
        }
    }

    /**
     * 停止任务当前的一轮。
     *
     * @param taskId - 任务编号。
     * @returns 有一轮被停止时为 true。
     * @throws 任务不存在或没有执行者时抛出。
     */
    async stop(taskId: string): Promise<boolean> {
        const runner = this.requireRunner();
        const task = this.requireTask(taskId);
        if (task.status !== 'running') {
            return false;
        }
        return runner.stop(task);
    }

    /**
     * 服务启动时调用：上次没做完的任务记为中断，并通知外循环。
     */
    recover(): void {
        for (const task of this.deps.store.listTasks(100)) {
            if (task.status !== 'running') {
                continue;
            }
            this.finishTurn(task, {
                status: 'interrupted',
                finalText: null,
                error: { code: 'restart', message: '服务重启，这一轮没有做完' },
                tokensIn: 0,
                tokensOut: 0,
            });
        }
    }

    /**
     * 进行中的任务，每个一行，用于运行开始时的提醒。
     *
     * @returns 例如 `t_4f2a91「整理周报」：第 1 轮进行中，已用 3 分钟`。
     */
    activeLines(): string[] {
        const now = this.deps.now();
        return this.deps.store
            .listTasks(100)
            .filter((task) => task.status === 'running')
            .map((task) => {
                const turn = this.deps.store.listTaskTurns(task.id).at(-1);
                const minutes = turn ? Math.max(1, Math.round((now - turn.startedAt) / 60_000)) : 0;
                return `${task.id}「${task.title}」：第 ${turn?.seq ?? 1} 轮进行中，已用 ${minutes} 分钟`;
            });
    }

    /** {@inheritDoc TaskEventSink.item} */
    item(taskId: string, kind: string, text: string): void {
        const task = this.deps.store.getTask(taskId);
        if (!task) {
            return;
        }
        const turn = this.deps.store.listTaskTurns(taskId).at(-1);
        const item = this.deps.store.appendTaskItem({
            taskId,
            turnSeq: turn?.seq ?? 1,
            at: this.deps.now(),
            kind,
            text: text.length > 4000 ? `${text.slice(0, 4000)}…` : text,
        });
        this.deps.emit(task, item);
    }

    /** {@inheritDoc TaskEventSink.turnFinished} */
    turnFinished(taskId: string, result: TaskTurnResult): void {
        const task = this.deps.store.getTask(taskId);
        if (!task) {
            return;
        }
        void this.verifyAndFinish(task, result).catch((error) =>
            this.deps.logError(`task ${taskId} result handling failed`, error),
        );
    }

    /**
     * 核实交付物，结束这一轮，再通知外循环。
     *
     * @param task - 任务。
     * @param result - 执行者报告的结果。
     */
    private async verifyAndFinish(task: TaskRecord, result: TaskTurnResult): Promise<void> {
        const report = result.status === 'completed' ? parseReport(result.finalText) : null;
        const deliverables =
            result.status === 'completed' ? await this.verifyDeliverables(task, report) : [];
        this.finishTurn(task, result, report, deliverables);
    }

    /**
     * 结束当前一轮、更新任务状态，并写一条通知。
     *
     * @param task - 任务。
     * @param result - 结果。
     * @param report - 解析出的报告。
     * @param deliverables - 核实过的交付物。
     */
    private finishTurn(
        task: TaskRecord,
        result: TaskTurnResult,
        report: TaskReport | null = null,
        deliverables: readonly TaskDeliverable[] = [],
    ): void {
        const now = this.deps.now();
        const turn = this.deps.store.listTaskTurns(task.id).at(-1);
        if (!turn || turn.status !== 'running') {
            return;
        }
        const finished = this.deps.store.finishTaskTurn(
            task.id,
            turn.seq,
            {
                status: result.status,
                finalText: result.finalText,
                report,
                deliverables,
                error: result.error,
                tokensIn: result.tokensIn,
                tokensOut: result.tokensOut,
            },
            now,
        );
        const status =
            result.status === 'completed'
                ? 'idle'
                : result.status === 'failed'
                  ? 'failed'
                  : result.error?.code === 'restart'
                    ? 'interrupted'
                    : 'stopped';
        const next = this.deps.store.updateTask(task.id, { status }, now);
        this.deps.emit(next);
        this.deps.notify(task.channel, notificationText(next, finished), {
            taskId: task.id,
            turn: finished.seq,
        });
    }

    /**
     * 核实交付物：报告里的路径（相对任务目录或绝对路径）必须在 `outputs/` 里且存在；
     * `outputs/` 里报告没提到的文件也列出来。存在的文件都登记进文件库。
     *
     * @param task - 任务。
     * @param report - 报告；解析失败时为 null，此时只列 `outputs/` 里的文件。
     * @returns 核实过的交付物。
     */
    private async verifyDeliverables(
        task: TaskRecord,
        report: TaskReport | null,
    ): Promise<TaskDeliverable[]> {
        const outputs = join(task.dir, OUTPUTS_DIR);
        const present = await listFiles(outputs);
        const result: TaskDeliverable[] = [];
        const claimed = new Set<string>();
        for (const item of report?.deliverables ?? []) {
            const raw = item.path.trim();
            const absolute = isAbsolute(raw)
                ? normalize(raw)
                : join(task.dir, normalize(raw.replace(/^\.\//, '')));
            const path = relative(task.dir, absolute);
            if (!absolute.startsWith(outputs + sep)) {
                result.push({
                    path: item.path,
                    description: item.description,
                    file: null,
                    problem: `不在 ${OUTPUTS_DIR}/ 里`,
                });
                continue;
            }
            claimed.add(absolute);
            if (!present.includes(absolute)) {
                result.push({
                    path: item.path,
                    description: item.description,
                    file: null,
                    problem: '报告里提到，但文件不存在',
                });
                continue;
            }
            const file = await this.deps.files.put({ path: absolute, source: 'task' });
            result.push({ path, description: item.description, file, problem: null });
        }
        for (const absolute of present) {
            if (claimed.has(absolute)) {
                continue;
            }
            const file = await this.deps.files.put({ path: absolute, source: 'task' });
            result.push({
                path: relative(task.dir, absolute),
                description: '',
                file,
                problem: report ? '报告没有提到' : null,
            });
        }
        return result;
    }

    /**
     * 取出执行者。
     *
     * @returns 执行者。
     * @throws 没有配置执行者时抛出。
     */
    private requireRunner(): TaskRunner {
        if (!this.deps.runner) {
            throw new Error('没有配置任务执行者，现在不能派任务。');
        }
        return this.deps.runner;
    }

    /**
     * 取出任务。
     *
     * @param taskId - 任务编号。
     * @returns 任务。
     * @throws 任务不存在时抛出。
     */
    private requireTask(taskId: string): TaskRecord {
        const task = this.deps.store.getTask(taskId.trim());
        if (!task) {
            throw new Error(`没有任务 ${taskId}。`);
        }
        return task;
    }
}

/**
 * 解析最终回答里的结构化报告。
 *
 * @param text - 最终回答原文。
 * @returns 报告；不是合法 JSON 或缺少字段时为 null。
 */
export function parseReport(text: string | null): TaskReport | null {
    if (!text) {
        return null;
    }
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) {
        return null;
    }
    try {
        const value = JSON.parse(text.slice(start, end + 1)) as Partial<TaskReport>;
        if (typeof value.summary !== 'string' || !Array.isArray(value.deliverables)) {
            return null;
        }
        return {
            summary: value.summary,
            deliverables: value.deliverables
                .filter((item) => item && typeof item.path === 'string' && item.path.trim() !== '')
                .map((item) => ({
                    path: item.path,
                    description: typeof item.description === 'string' ? item.description : '',
                })),
            checks: stringArray(value.checks),
            unresolved: stringArray(value.unresolved),
        };
    } catch {
        return null;
    }
}

/**
 * 写给模型的任务通知。
 *
 * @param task - 任务。
 * @param turn - 刚结束的一轮。
 * @returns 通知正文。
 */
export function notificationText(task: TaskRecord, turn: TaskTurnRecord): string {
    const head = `任务 ${task.id}「${task.title}」第 ${turn.seq} 轮`;
    const took = turn.endedAt ? `，用时 ${formatDuration(turn.endedAt - turn.startedAt)}` : '';
    if (turn.status === 'failed') {
        return `${head}失败${took}：${turn.error?.message ?? '原因不明'}。可以用 task_send 让它重试，或者告诉对方。`;
    }
    if (turn.status === 'interrupted') {
        return `${head}中断了：${turn.error?.message ?? '被停止'}。需要的话用 task_send 让它继续。`;
    }
    const lines = [`${head}完成${took}。`];
    if (turn.report) {
        lines.push(`它的总结：${turn.report.summary}`);
    } else if (turn.finalText) {
        lines.push(`它的回答（不是要求的报告格式）：${turn.finalText.slice(0, 2000)}`);
    }
    const ok = turn.deliverables.filter((item) => item.file && !item.problem);
    const unlisted = turn.deliverables.filter((item) => item.file && item.problem);
    const missing = turn.deliverables.filter((item) => !item.file);
    if (ok.length > 0) {
        lines.push('交付物（已核实并登记进文件库，可以用文件编号 read 查看、用 send 发出）：');
        lines.push(...ok.map((item) => `- ${describeDeliverable(item)}`));
    }
    if (unlisted.length > 0) {
        lines.push('outputs/ 里还有这些文件：');
        lines.push(...unlisted.map((item) => `- ${describeDeliverable(item)}`));
    }
    if (missing.length > 0) {
        lines.push('有问题的交付物：');
        lines.push(...missing.map((item) => `- ${item.path}：${item.problem}`));
    }
    if (ok.length + unlisted.length === 0) {
        lines.push('outputs/ 里没有文件。');
    }
    if (turn.report?.checks.length) {
        lines.push(`它做过的检查：${turn.report.checks.join('；')}`);
    }
    if (turn.report?.unresolved.length) {
        lines.push(`没做完或需要决定的：${turn.report.unresolved.join('；')}`);
    }
    lines.push('这是它自己的汇报。发给对方之前先看一下交付物；不对就用 task_send 让它改。');
    return lines.join('\n');
}

/**
 * 一个交付物的描述。
 *
 * @param item - 交付物，`file` 不为 null。
 * @returns 例如 `f_3a9c51d2 report.docx（34.2 KB）：本周周报`。
 */
function describeDeliverable(item: TaskDeliverable): string {
    const file = item.file!;
    const purpose = item.description ? `：${item.description}` : '';
    return `${file.id} ${item.path}（${file.mime}，${formatBytes(file.size)}）${purpose}`;
}

/**
 * 把时长写成便于阅读的文字。
 *
 * @param ms - 毫秒。
 * @returns 例如 `42 秒`、`3 分 12 秒`。
 */
function formatDuration(ms: number): string {
    const seconds = Math.round(ms / 1000);
    if (seconds < 60) {
        return `${seconds} 秒`;
    }
    return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

/**
 * 取出字符串数组，忽略其他值。
 *
 * @param value - 任意值。
 * @returns 其中的非空字符串。
 */
function stringArray(value: unknown): string[] {
    return Array.isArray(value)
        ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
        : [];
}

/**
 * 递归列出目录里的文件，跳过隐藏文件。
 *
 * @param dir - 目录。
 * @returns 文件的绝对路径；目录不存在时为空数组。
 */
async function listFiles(dir: string): Promise<string[]> {
    let entries;
    try {
        entries = await readdir(dir, { withFileTypes: true });
    } catch {
        return [];
    }
    const files: string[] = [];
    for (const entry of entries) {
        if (entry.name.startsWith('.')) {
            continue;
        }
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
            files.push(...(await listFiles(path)));
        } else if ((await stat(path)).isFile()) {
            files.push(path);
        }
    }
    return files.sort();
}
