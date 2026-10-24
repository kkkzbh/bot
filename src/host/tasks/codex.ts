/**
 * Codex 任务执行者：通过 `codex app-server`（标准输入输出上的 JSON-RPC）开始、追问和停止任务。
 *
 * 一个 app-server 子进程服务所有任务，第一次派任务时启动，退出后下次用到时重新启动；启动时
 * 关掉个人配置里和任务无关的功能，见 {@link ISOLATION_ARGS}。每个
 * 任务对应 Codex 的一个线程，线程目录就是任务目录；沙箱由配置决定（见
 * {@link CodexRunnerOptions.sandbox}），不需要审批。最终回答用 `outputSchema` 约束成结构化报告。
 *
 * 协议依据 Codex 0.157.1 用 `codex app-server generate-ts` 生成的类型，只用到其中少数方法；
 * 实测记录见 `docs/research/task-delegation-2026-10-23.md`。
 */
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import type { RunError, TaskRecord, TaskRunnerConfig } from '../../core/store/types.js';
import {
    TASK_REPORT_SCHEMA,
    type TaskEventSink,
    type TaskInput,
    type TaskRunner,
} from '../../core/tasks.js';

/** 以 Promise 形式执行外部命令。 */
const run = promisify(execFile);
/** 普通请求的超时（毫秒）；一轮任务本身不受这个限制。 */
const REQUEST_TIMEOUT_MS = 60_000;
/** 命令输出在进展里最多保留的字符数。 */
const OUTPUT_PREVIEW = 600;

/**
 * 启动 app-server 时关掉的功能和配置。本机的 Codex 配置是给人日常使用的，带着插件、MCP 服务、
 * 浏览器和电脑操作、钩子和子代理；任务继承它们时，启动要连上十几个 MCP 服务，任务还会调用个人
 * 配置里的工具，每次模型调用的上下文也更长。任务只需要命令行、改文件、联网和生成图片。`code_mode_host`
 * 是 Codex 执行命令的方式，不能关。
 */
export const ISOLATION_ARGS: readonly string[] = [
    ...[
        'apps',
        'plugins',
        'remote_plugin',
        'browser_use',
        'browser_use_external',
        'computer_use',
        'in_app_browser',
        'hooks',
        'multi_agent',
        'multi_agent_v2',
        'skill_search',
        'tool_suggest',
    ].flatMap((feature) => ['--disable', feature]),
    '-c',
    'mcp_servers={}',
];

/** Codex 执行者的配置。 */
export interface CodexRunnerOptions {
    /** `codex` 可执行文件。 */
    readonly bin: string;
    /** 模型名。 */
    readonly model: string;
    /** 推理强度，例如 `high`。 */
    readonly effort: string;
    /**
     * Codex 执行命令时的沙箱。`workspace-write` 只能写任务目录、可以联网；`danger-full-access`
     * 不用沙箱，和外循环的 `bash` 一样。本机的 Codex 0.157.1 建不起 bubblewrap 沙箱（“cannot
     * establish app-server socket mount isolation”，干净的 `CODEX_HOME` 下也一样），所以缺省不用。
     */
    readonly sandbox: 'workspace-write' | 'danger-full-access';
    /** Codex 子进程的环境变量，已经去掉密钥。 */
    readonly env: NodeJS.ProcessEnv;
    /** 记录日志。 */
    readonly log: (level: 'info' | 'error', message: string, error?: unknown) => void;
}

/** 一个线程当前的状态。 */
interface ThreadState {
    /** 对应的任务编号。 */
    readonly taskId: string;
    /** 进行中的一轮的编号；空闲时为 null。 */
    turnId: string | null;
    /** 是否有一轮在进行（`turn/start` 已经发出，还没收到 `turn/completed`）。 */
    active: boolean;
    /** 这一轮的最终回答。 */
    finalText: string | null;
    /** 这一轮开始时线程累计的输入、输出 tokens。 */
    baseline: { input: number; output: number };
    /** 线程目前累计的输入、输出 tokens。 */
    total: { input: number; output: number };
}

/** 等待响应的请求。 */
interface PendingRequest {
    /** 收到结果时调用。 */
    readonly resolve: (value: any) => void;
    /** 收到错误或超时时调用。 */
    readonly reject: (error: Error) => void;
    /** 超时计时器。 */
    readonly timer: ReturnType<typeof setTimeout>;
}

/** 通过 Codex app-server 执行任务。 */
export class CodexTaskRunner implements TaskRunner {
    /** 执行者名称。 */
    readonly name = 'codex';
    /** 模型、思考程度和沙箱，取自配置。 */
    readonly config: TaskRunnerConfig;
    /** 外循环的进展接口。 */
    private sink: TaskEventSink | null = null;
    /** app-server 子进程；没有启动时为 null。 */
    private child: ChildProcessWithoutNullStreams | null = null;
    /** 正在启动的过程，避免并发启动两个子进程。 */
    private starting: Promise<void> | null = null;
    /** 下一个请求编号。 */
    private nextId = 1;
    /** 等待响应的请求，键是请求编号。 */
    private readonly pending = new Map<number, PendingRequest>();
    /** 已加载的线程，键是线程编号。 */
    private readonly threads = new Map<string, ThreadState>();
    /** 子进程最近的错误输出，进程意外退出时用于说明原因。 */
    private stderrTail: string[] = [];

    /**
     * @param options - 可执行文件、模型、推理强度、环境变量和日志。
     */
    constructor(private readonly options: CodexRunnerOptions) {
        this.config = { model: options.model, effort: options.effort, sandbox: options.sandbox };
    }

    /** {@inheritDoc TaskRunner.attach} */
    attach(sink: TaskEventSink): void {
        this.sink = sink;
    }

    /** {@inheritDoc TaskRunner.start} */
    async start(task: TaskRecord, input: TaskInput): Promise<{ readonly threadId: string }> {
        await this.ensureServer();
        await initGit(task.dir);
        const result = await this.request('thread/start', {
            cwd: task.dir,
            model: this.options.model,
            sandbox: this.options.sandbox,
            approvalPolicy: 'never',
            serviceName: 'qqbot-core',
        });
        const threadId = String(result.thread.id);
        this.threads.set(threadId, newThreadState(task.id));
        await this.startTurn(threadId, task, input);
        return { threadId };
    }

    /** {@inheritDoc TaskRunner.continue} */
    async continue(task: TaskRecord, input: TaskInput): Promise<'steered' | 'started'> {
        if (!task.threadId) {
            throw new Error('任务还没有对应的 Codex 线程。');
        }
        await this.ensureServer();
        let state = this.threads.get(task.threadId);
        if (state?.active && state.turnId) {
            await this.request('turn/steer', {
                threadId: task.threadId,
                input: userInput(input),
                expectedTurnId: state.turnId,
            });
            return 'steered';
        }
        if (!state) {
            await this.request('thread/resume', {
                threadId: task.threadId,
                cwd: task.dir,
                model: this.options.model,
                sandbox: this.options.sandbox,
                approvalPolicy: 'never',
            });
            state = newThreadState(task.id);
            this.threads.set(task.threadId, state);
        }
        await this.startTurn(task.threadId, task, input);
        return 'started';
    }

    /** {@inheritDoc TaskRunner.stop} */
    async stop(task: TaskRecord): Promise<boolean> {
        const state = task.threadId ? this.threads.get(task.threadId) : undefined;
        if (!state?.active || !state.turnId || !this.child) {
            return false;
        }
        await this.request('turn/interrupt', { threadId: task.threadId, turnId: state.turnId });
        return true;
    }

    /** 结束 app-server 子进程，服务停止时调用。 */
    close(): void {
        this.child?.kill('SIGTERM');
        this.child = null;
    }

    /**
     * 在线程上开始新的一轮。
     *
     * @param threadId - 线程编号。
     * @param task - 任务，用于确定可写目录。
     * @param input - 输入。
     */
    private async startTurn(threadId: string, task: TaskRecord, input: TaskInput): Promise<void> {
        const state = this.threads.get(threadId)!;
        state.active = true;
        state.turnId = null;
        state.finalText = null;
        state.baseline = { ...state.total };
        try {
            const result = await this.request('turn/start', {
                threadId,
                input: userInput(input),
                model: this.options.model,
                effort: this.options.effort,
                approvalPolicy: 'never',
                sandboxPolicy:
                    this.options.sandbox === 'workspace-write'
                        ? {
                              type: 'workspaceWrite',
                              writableRoots: [task.dir],
                              networkAccess: true,
                              excludeTmpdirEnvVar: false,
                              excludeSlashTmp: false,
                          }
                        : { type: 'dangerFullAccess' },
                outputSchema: TASK_REPORT_SCHEMA,
            });
            state.turnId ??= result?.turn?.id ? String(result.turn.id) : null;
        } catch (error) {
            state.active = false;
            throw error;
        }
    }

    /**
     * 确保 app-server 已经启动并完成握手。
     *
     * @throws 无法启动或握手失败时抛出，说明原因。
     */
    private ensureServer(): Promise<void> {
        if (this.child) {
            return Promise.resolve();
        }
        this.starting ??= this.spawnServer().finally(() => {
            this.starting = null;
        });
        return this.starting;
    }

    /**
     * 启动 app-server 子进程并握手。
     *
     * @throws 无法启动或握手失败时抛出。
     */
    private async spawnServer(): Promise<void> {
        const child = spawn(this.options.bin, ['app-server', ...ISOLATION_ARGS], {
            env: this.options.env,
            stdio: ['pipe', 'pipe', 'pipe'],
        });
        this.child = child;
        this.stderrTail = [];
        createInterface({ input: child.stdout }).on('line', (line) => this.onLine(line));
        createInterface({ input: child.stderr }).on('line', (line) => {
            this.stderrTail = [...this.stderrTail.slice(-19), line];
        });
        child.on('error', (error) => this.onExit(child, `无法启动 Codex：${error.message}`));
        child.on('exit', (code, signal) =>
            this.onExit(child, `Codex 进程退出（${signal ?? `退出码 ${code}`}）`),
        );
        await this.request('initialize', {
            clientInfo: { name: 'qqbot-core', title: null, version: '0.0.0' },
        });
        this.write({ method: 'initialized' });
        this.options.log('info', `codex app-server started model=${this.options.model}`);
    }

    /**
     * 子进程退出：等待中的请求和进行中的任务都以失败结束。
     *
     * @param child - 退出的子进程。
     * @param reason - 退出原因。
     */
    private onExit(child: ChildProcessWithoutNullStreams, reason: string): void {
        if (this.child !== child) {
            return;
        }
        this.child = null;
        const detail = this.stderrTail.slice(-3).join(' | ');
        const message = detail ? `${reason}：${detail}` : reason;
        this.options.log('error', message);
        for (const [id, pending] of this.pending) {
            clearTimeout(pending.timer);
            pending.reject(new Error(message));
            this.pending.delete(id);
        }
        for (const [threadId, state] of this.threads) {
            if (state.active) {
                this.sink?.turnFinished(state.taskId, {
                    status: 'failed',
                    finalText: null,
                    error: { code: 'codex_exited', stage: 'process', message },
                    tokensIn: 0,
                    tokensOut: 0,
                });
            }
            this.threads.delete(threadId);
        }
    }

    /**
     * 发出一个请求并等待响应。
     *
     * @param method - 方法名。
     * @param params - 参数。
     * @returns 响应的 `result`。
     * @throws 返回错误、超时或进程退出时抛出，消息是 Codex 给出的说明。
     */
    private request(method: string, params: unknown): Promise<any> {
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error(`Codex 没有在 ${REQUEST_TIMEOUT_MS / 1000} 秒内响应 ${method}`));
            }, REQUEST_TIMEOUT_MS);
            this.pending.set(id, { resolve, reject, timer });
            this.write({ id, method, params });
        });
    }

    /**
     * 写一条 JSON-RPC 消息。
     *
     * @param message - 消息。
     */
    private write(message: unknown): void {
        this.child?.stdin.write(`${JSON.stringify(message)}\n`);
    }

    /**
     * 处理 app-server 输出的一行：响应、服务端请求或通知。
     *
     * @param line - 一行 JSON。
     */
    private onLine(line: string): void {
        let message: any;
        try {
            message = JSON.parse(line);
        } catch {
            return;
        }
        if (message.id !== undefined && message.method === undefined) {
            const pending = this.pending.get(message.id);
            if (pending) {
                clearTimeout(pending.timer);
                this.pending.delete(message.id);
                if (message.error) {
                    pending.reject(new Error(String(message.error.message ?? 'Codex 返回错误')));
                } else {
                    pending.resolve(message.result);
                }
            }
            return;
        }
        if (message.id !== undefined) {
            this.onServerRequest(message.id, String(message.method), message.params);
            return;
        }
        try {
            this.onNotification(String(message.method), message.params ?? {});
        } catch (error) {
            this.options.log(
                'error',
                `handling codex notification ${message.method} failed`,
                error,
            );
        }
    }

    /**
     * 处理服务端请求。审批策略是“不需要审批”，正常不会收到审批请求；万一收到就拒绝，
     * 并记一条进展。
     *
     * @param id - 请求编号。
     * @param method - 方法名。
     * @param params - 参数。
     */
    private onServerRequest(id: unknown, method: string, params: any): void {
        const state = params?.threadId ? this.threads.get(String(params.threadId)) : undefined;
        if (method.endsWith('requestApproval') || method === 'execCommandApproval') {
            this.write({ id, result: { decision: 'decline' } });
            if (state) {
                this.sink?.item(state.taskId, 'error', `Codex 请求审批（${method}），已拒绝`);
            }
            return;
        }
        if (method === 'item/tool/requestUserInput') {
            this.write({ id, result: { answers: {} } });
            if (state) {
                this.sink?.item(
                    state.taskId,
                    'question',
                    `Codex 想问用户：${JSON.stringify(params)}`,
                );
            }
            return;
        }
        this.write({ id, error: { code: -32601, message: `qqbot-core 不支持 ${method}` } });
    }

    /**
     * 处理通知：记录进展、统计用量、在一轮结束时报告结果。
     *
     * @param method - 通知名。
     * @param params - 参数。
     */
    private onNotification(method: string, params: any): void {
        const state = params.threadId ? this.threads.get(String(params.threadId)) : undefined;
        if (!state) {
            return;
        }
        switch (method) {
            case 'turn/started':
                state.turnId = String(params.turn.id);
                return;
            case 'item/completed':
                this.onItem(state, params.item);
                return;
            case 'thread/tokenUsage/updated': {
                const total = params.tokenUsage?.total;
                if (total) {
                    state.total = {
                        input: Number(total.inputTokens ?? 0),
                        output: Number(total.outputTokens ?? 0),
                    };
                }
                return;
            }
            case 'error':
                this.sink?.item(state.taskId, 'error', errorText(params.error?.message));
                return;
            case 'turn/completed':
                this.onTurnCompleted(state, params.turn);
                return;
        }
    }

    /**
     * 把完成的一项转成进展。
     *
     * @param state - 线程状态。
     * @param item - Codex 的一项。
     */
    private onItem(state: ThreadState, item: any): void {
        const sink = this.sink;
        if (!sink || !item) {
            return;
        }
        switch (item.type) {
            case 'agentMessage':
                if (item.phase === 'final_answer') {
                    state.finalText = String(item.text ?? '');
                    sink.item(state.taskId, 'answer', state.finalText);
                } else {
                    sink.item(state.taskId, 'message', String(item.text ?? ''));
                }
                return;
            case 'commandExecution': {
                const output = String(item.aggregatedOutput ?? '').trim();
                const preview =
                    output.length > OUTPUT_PREVIEW ? `…${output.slice(-OUTPUT_PREVIEW)}` : output;
                const exit =
                    item.exitCode === null || item.exitCode === undefined
                        ? ''
                        : `（退出码 ${item.exitCode}）`;
                sink.item(
                    state.taskId,
                    'command',
                    `$ ${unwrapShell(String(item.command ?? ''))}${exit}${preview ? `\n${preview}` : ''}`,
                );
                return;
            }
            case 'fileChange':
                sink.item(
                    state.taskId,
                    'file_change',
                    (item.changes ?? [])
                        .map((change: any) => `${changeLabel(change.kind)} ${change.path}`)
                        .join('\n'),
                );
                return;
            case 'webSearch':
                sink.item(
                    state.taskId,
                    'search',
                    `搜索：${item.query ?? item.action?.query ?? ''}`,
                );
                return;
            case 'mcpToolCall':
                sink.item(state.taskId, 'tool', `${item.server}.${item.tool}`);
                return;
            case 'plan':
                sink.item(state.taskId, 'plan', String(item.text ?? ''));
                return;
        }
    }

    /**
     * 一轮结束：报告结果，线程回到空闲。
     *
     * @param state - 线程状态。
     * @param turn - Codex 的一轮。
     */
    private onTurnCompleted(state: ThreadState, turn: any): void {
        state.active = false;
        state.turnId = null;
        const status: 'completed' | 'failed' | 'interrupted' =
            turn?.status === 'completed'
                ? 'completed'
                : turn?.status === 'interrupted'
                  ? 'interrupted'
                  : 'failed';
        let error: RunError | null = null;
        if (status === 'failed') {
            error = {
                code: 'codex_turn_failed',
                stage: 'turn',
                message: errorText(turn?.error?.message),
            };
        } else if (status === 'interrupted') {
            error = { code: 'stopped', message: '被停止了' };
        }
        this.sink?.turnFinished(state.taskId, {
            status,
            finalText: state.finalText,
            error,
            tokensIn: Math.max(0, state.total.input - state.baseline.input),
            tokensOut: Math.max(0, state.total.output - state.baseline.output),
        });
    }
}

/**
 * 新线程的初始状态。
 *
 * @param taskId - 任务编号。
 * @returns 空闲的线程状态。
 */
function newThreadState(taskId: string): ThreadState {
    return {
        taskId,
        turnId: null,
        active: false,
        finalText: null,
        baseline: { input: 0, output: 0 },
        total: { input: 0, output: 0 },
    };
}

/**
 * 把输入转成 Codex 的用户输入。
 *
 * @param input - 文字和图片路径。
 * @returns `UserInput` 数组。
 */
function userInput(input: TaskInput): unknown[] {
    return [
        { type: 'text', text: input.text, text_elements: [] },
        ...input.images.map((path) => ({ type: 'localImage', path })),
    ];
}

/**
 * 在任务目录里建 git 仓库，便于之后查看每一轮的改动。已有仓库或 git 不可用时跳过。
 *
 * @param dir - 任务目录。
 */
async function initGit(dir: string): Promise<void> {
    if (existsSync(join(dir, '.git'))) {
        return;
    }
    try {
        await run('git', ['init', '-q'], { cwd: dir });
    } catch {
        // 没有 git 也能执行任务。
    }
}

/**
 * 取出 Codex 错误里给人看的说明。上游错误常常是一段 JSON，里面的 `error.message` 才是原因，
 * 例如“当前账号不支持这个模型”。
 *
 * @param raw - 原始错误说明。
 * @returns 说明；没有时为“原因不明”。
 */
export function errorText(raw: unknown): string {
    if (typeof raw !== 'string' || raw.trim() === '') {
        return '原因不明';
    }
    try {
        const parsed = JSON.parse(raw);
        const inner = parsed?.error?.message ?? parsed?.message;
        const status = parsed?.status ? `HTTP ${parsed.status}：` : '';
        return typeof inner === 'string' ? `${status}${inner}` : raw;
    } catch {
        return raw;
    }
}

/**
 * 去掉 Codex 包在命令外面的 `zsh -lc "…"`，只显示真正执行的命令。
 *
 * @param command - Codex 记录的命令。
 * @returns 内层命令；不是这种格式时原样返回。
 */
function unwrapShell(command: string): string {
    const match = /^\S*(?:ba|z)?sh -lc ["']([\s\S]*)["']$/.exec(command);
    return match ? match[1]! : command;
}

/**
 * 文件改动种类的显示名称。
 *
 * @param kind - Codex 的改动种类。
 * @returns 例如 `新建`、`修改`、`删除`。
 */
function changeLabel(kind: unknown): string {
    const type = typeof kind === 'object' && kind !== null ? (kind as any).type : kind;
    return type === 'add' ? '新建' : type === 'delete' ? '删除' : '修改';
}
