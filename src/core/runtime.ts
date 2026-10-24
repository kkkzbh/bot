/**
 * 外循环运行时：接收消息、调度运行、把智能体的发言送到渠道，并向界面推送变化。
 *
 * 这是 core 对宿主暴露的唯一入口；宿主只需要提供存储、模型和渠道。
 */
import {
    summarizeActivity,
    type ActivityDetail,
    type ActivityLink,
    type ActivitySummary,
    type TaskTurnLinks,
} from './activities.js';
import {
    buildSystemSections,
    digestSections,
    localDate,
    type AgentProfile,
    type Person,
} from './agent/context.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentLimits } from './agent/limits.js';
import { modelRunError, runAgentLoop, type AgentLoopResult } from './agent/loop.js';
import {
    activeTasksMessage,
    COMPACTION_PROMPT,
    interruptMessage,
    keepFrom,
    messageTokens,
    missingToolResults,
    notesSnapshot,
    receivedMessage,
    summaryMessage,
    truncationMessage,
} from './agent/transcript.js';
import type { FileLibrary } from './files.js';
import type { ModelMessage, ModelPort } from './model.js';
import { RunHandle, STOP_REQUESTED, TurnScheduler } from './scheduler/scheduler.js';
import type {
    ConversationItem,
    CoreEventRecord,
    CoreStore,
    DailyUsage,
    OutboundDraft,
    OutboundRecord,
    RunContext,
    RunError,
    RunRecord,
    RunStepRecord,
    SegmentReason,
    TaskItemRecord,
    TaskRecord,
    TaskTurnRecord,
    TaskTurnRef,
    TranscriptEntry,
    TranscriptSegment,
} from './store/types.js';
import { TaskManager, type TaskRunner } from './tasks.js';
import { noteTools, sendTool } from './tools/builtin.js';
import { ToolRegistry, type AgentTool } from './tools/registry.js';
import { taskTools } from './tools/tasks.js';
import { workspaceTools } from './tools/workspace.js';

/** 一个对外渠道：负责把智能体的发言送到对方面前。 */
export interface OutboundChannel {
    /** 渠道说明，写进系统提示词，让模型知道自己在哪里说话。 */
    readonly label: string;
    /** 在这个渠道上和它说话的人。V1 的渠道都是一对一的。 */
    readonly person: Person;

    /**
     * 投递一条消息。
     *
     * 能立即确认送达的渠道应在投递后调用 {@link AgentRuntime.confirmDelivery}；网页渠道由页面
     * 显示后回传确认。
     *
     * @param outbound - 已经落库、状态为 `intent` 的发送记录。
     */
    deliver(outbound: OutboundRecord): Promise<void>;
}

/**
 * 运行时推送给订阅者的变化，网页通过 SSE 实时收到。
 *
 * - `event`：新的入站事件（收到的消息或系统提示）。
 * - `outbound`：新的发送记录，或已有记录的送达状态变化。
 * - `run`：运行开始或结束。
 * - `task`：任务状态变化，或者有了新的进展（`item`）。
 */
export type RuntimeUpdate =
    | { readonly type: 'event'; readonly event: CoreEventRecord }
    | { readonly type: 'outbound'; readonly outbound: OutboundRecord }
    | { readonly type: 'run'; readonly run: RunRecord }
    | { readonly type: 'task'; readonly task: TaskRecord; readonly item: TaskItemRecord | null };

/** 创建运行时需要的部件和配置。 */
export interface AgentRuntimeOptions {
    /** 持久化存储。 */
    readonly store: CoreStore;
    /** 主智能体使用的模型。 */
    readonly model: ModelPort;
    /** 可用渠道，键是渠道名，例如 `web`。 */
    readonly channels: Readonly<Record<string, OutboundChannel>>;
    /** 智能体自己的人设。 */
    readonly profile: AgentProfile;
    /** 步数与 token 上限。 */
    readonly limits: AgentLimits;
    /** 对话记录的压缩阈值与保留量。 */
    readonly compaction: CompactionOptions;
    /** 文件库。 */
    readonly files: FileLibrary;
    /** 工作区根目录，每个人一个子目录，以人的编号命名。 */
    readonly workspaceRoot: string;
    /** 写进系统提示词的运行环境说明，例如系统和可用的命令行工具；工作区路径由运行时补上。 */
    readonly environment?: string;
    /** `bash` 使用的环境变量，宿主负责去掉密钥；省略时只给 `PATH`、`HOME`、`LANG`。 */
    readonly shellEnv?: NodeJS.ProcessEnv;
    /** 任务执行者；省略时任务工具会报错“没有配置任务执行者”。 */
    readonly taskRunner?: TaskRunner | null;
    /** 内置工具之外的额外工具，主要用于测试。 */
    readonly extraTools?: readonly AgentTool<any>[];
    /** 取当前时间（毫秒），默认 `Date.now`。 */
    readonly now?: () => number;
    /** 记录运行时内部错误；省略时忽略。 */
    readonly logError?: (message: string, error: unknown) => void;
}

/** 对话记录的压缩设置。 */
export interface CompactionOptions {
    /** 系统提示词加当前段落的估算 tokens 超过这个值时，运行开始前先压缩。 */
    readonly thresholdTokens: number;
    /** 压缩时原样保留的最近几轮的估算 token 上限。 */
    readonly keepTokens: number;
}

/** 每个段落开头的笔记快照包含的笔记条数。 */
const NOTES_IN_SNAPSHOT = 12;

/**
 * 系统提示词里关于工作区的说明。不写工作区的绝对路径：路径因人而异，写进去会让不同人的
 * 系统提示词前缀不同，提示词缓存不能共用；评测里每次采样的临时目录不同，实测首次缓存命中从
 * 78% 掉到 17%。bash 的当前目录就是工作区，相对路径够用。
 */
const WORKSPACE_NOTE =
    '你有一个自己的工作区：bash 的当前目录就是它，read、write、edit 的相对路径也以它为起点。';

/**
 * 外循环运行时。
 *
 * 负责：
 * - 受理收到的消息并交给调度器；
 * - 每次运行时组装上下文、执行主智能体循环、记录结果；
 * - 把智能体的发言写成发送记录并交给渠道；
 * - 运行失败时在对话里留下提示；
 * - 把所有变化推送给订阅者。
 */
export class AgentRuntime {
    /** 持久化存储。 */
    private readonly store: CoreStore;
    /** 取当前时间。 */
    private readonly now: () => number;
    /** 内置工具加额外工具。 */
    private readonly tools: ToolRegistry;
    /** 运行调度器。 */
    private readonly scheduler: TurnScheduler;
    /** 任务管理。 */
    private readonly tasks: TaskManager;
    /** 变化的订阅者。 */
    private readonly listeners = new Set<(update: RuntimeUpdate) => void>();

    /**
     * @param options - 部件与配置。
     * @throws 额外工具与内置工具重名时抛出。
     */
    constructor(private readonly options: AgentRuntimeOptions) {
        this.store = options.store;
        this.now = options.now ?? Date.now;
        this.tasks = new TaskManager({
            store: options.store,
            files: options.files,
            runner: options.taskRunner ?? null,
            now: this.now,
            notify: (channel, text, ref) => this.receiveTaskNotice(channel, text, ref),
            emit: (task, item) => this.emit({ type: 'task', task, item: item ?? null }),
            logError: (message, error) => this.logError(message, error),
        });
        this.tools = new ToolRegistry([
            sendTool,
            ...noteTools(options.store, options.profile.timezone),
            ...workspaceTools({ shellEnv: options.shellEnv ?? minimalShellEnv() }),
            ...taskTools(this.tasks),
            ...(options.extraTools ?? []),
        ]);
        this.scheduler = new TurnScheduler({
            hasPendingWork: () => this.store.listUnclaimedMessages().length > 0,
            execute: (handle) => this.executeRun(handle),
            onError: (error) => this.logError('run execution crashed', error),
        });
    }

    /**
     * 受理渠道上收到的一条消息。消息先记为未读：空闲时立即开始一次运行；正在运行时，由当前运行在
     * 一批工具执行完后插进去，或者留给下一次运行。同一渠道、同一 `clientMessageId` 只受理
     * 一次，重复提交返回第一次的事件。
     *
     * 界面立即收到推送；返回之前把消息提交到磁盘，所以调用方拿到返回值时，消息已经不会因
     * 进程崩溃而丢失。
     *
     * @param input - `channel` 是渠道，`text` 是正文，`attachments` 是已经存进文件库的附件编号，
     *   `clientMessageId` 是客户端生成的去重编号。
     * @returns 落库的事件。
     * @throws 渠道没有配置，或附件不在文件库里时抛出。
     */
    receiveMessage(input: {
        readonly channel: string;
        readonly text: string;
        readonly attachments?: readonly string[];
        readonly clientMessageId: string;
    }): CoreEventRecord {
        this.requireChannel(input.channel);
        const { event, created } = this.store.appendEvent(
            {
                source: 'person',
                channel: input.channel,
                kind: 'message',
                text: input.text,
                attachments: input.attachments ?? [],
                dedupeKey: `${input.channel}:${input.clientMessageId}`,
            },
            this.now(),
        );
        if (created) {
            this.emit({ type: 'event', event });
            this.scheduler.notify();
        }
        this.store.flush();
        return event;
    }

    /**
     * 读取最近的任务。
     *
     * @param limit - 最多返回的条数。
     * @returns 任务，最近变化的在前。
     */
    taskList(limit: number): TaskRecord[] {
        return this.store.listTasks(limit);
    }

    /**
     * 读取一个任务、它的每一轮和最近的进展。
     *
     * @param id - 任务编号。
     * @returns 任务详情；不存在时为 null。
     */
    task(id: string): {
        readonly task: TaskRecord;
        readonly turns: (TaskTurnRecord & TaskTurnLinks)[];
        readonly items: TaskItemRecord[];
    } | null {
        const task = this.store.getTask(id);
        if (!task) {
            return null;
        }
        return {
            task,
            turns: this.store.listTaskTurns(id).map((turn) => ({
                ...turn,
                ...this.turnLinks(turn),
            })),
            items: this.store.listTaskItems(id, 500),
        };
    }

    /**
     * 停止任务当前的一轮（网页上点了停止）。
     *
     * @param id - 任务编号。
     * @returns 有一轮被停止时为 true。
     * @throws 任务不存在或没有执行者时抛出。
     */
    stopTask(id: string): Promise<boolean> {
        return this.tasks.stop(id);
    }

    /** 文件库。 */
    get files(): FileLibrary {
        return this.options.files;
    }

    /**
     * 确认一条消息已经送达，并推送变化。
     *
     * @param outboundId - 发送记录编号。
     * @returns 更新后的发送记录；不存在时为 null。
     */
    confirmDelivery(outboundId: string): OutboundRecord | null {
        const outbound = this.store.markOutboundDelivered(outboundId, this.now());
        if (outbound) {
            this.emit({ type: 'outbound', outbound });
        }
        return outbound;
    }

    /**
     * 按编号读取事件。
     *
     * @param id - 事件编号。
     * @returns 事件；不存在时为 null。
     */
    event(id: string): CoreEventRecord | null {
        return this.store.getEvent(id);
    }

    /**
     * 读取某个渠道最近的对话。
     *
     * @param channel - 渠道。
     * @param limit - 最多返回的条数。
     * @returns 按到达顺序从旧到新排列的对话。
     */
    conversation(channel: string, limit: number): ConversationItem[] {
        return this.store.listConversation(channel, limit);
    }

    /**
     * 分页读取活动，最近有运行的在前。
     *
     * @param limit - 每页条数。
     * @param before - 上一页最后一个活动的编号；省略时从最新开始。
     * @returns 本页活动的概要。
     */
    activities(limit: number, before?: string): ActivitySummary[] {
        return this.store
            .listActivities(limit, before)
            .map((first) =>
                summarizeActivity(
                    this.store.listActivityRuns(first.id),
                    this.store.listActivityTaskTurns(first.id),
                    this.store.getEvent(first.triggerEventId)?.text ?? null,
                ),
            );
    }

    /**
     * 读取一个活动：每次运行的步骤和上下文，以及其间派出和处理的任务轮次。
     *
     * @param id - 活动编号，也可以是活动里任意一次运行的编号。
     * @returns 活动详情；运行不存在时为 null。
     */
    activity(id: string): ActivityDetail | null {
        const run = this.store.getRun(id);
        if (!run) {
            return null;
        }
        const runs = this.store.listActivityRuns(run.activityId);
        const turns = this.store.listActivityTaskTurns(run.activityId);
        const title = this.store.getEvent(runs[0]!.triggerEventId)?.text ?? null;
        return {
            summary: summarizeActivity(runs, turns, title),
            runs: runs.map((item) => ({
                run: item,
                trigger: this.store.getEvent(item.triggerEventId),
                steps: this.store.listRunSteps(item.id),
                context: this.runContext(item.id),
            })),
            turns: turns.flatMap((turn) => {
                const task = this.store.getTask(turn.taskId);
                return task ? [{ task, turn, ...this.turnLinks(turn) }] : [];
            }),
        };
    }

    /**
     * 任务一轮的发起者和通知的处理者。
     *
     * @param turn - 任务的一轮。
     * @returns 两者所在的运行和活动。
     */
    private turnLinks(turn: TaskTurnRecord): TaskTurnLinks {
        const notice = this.store.findTaskNotice({ taskId: turn.taskId, turn: turn.seq });
        return {
            startedIn: this.activityLink(turn.runId),
            handledBy: this.activityLink(notice?.claimedRunId ?? null),
        };
    }

    /**
     * 指向一次运行及其活动的链接。
     *
     * @param runId - 运行编号。
     * @returns 链接；运行不存在时为 null。
     */
    private activityLink(runId: string | null): ActivityLink | null {
        const run = runId ? this.store.getRun(runId) : null;
        if (!run) {
            return null;
        }
        const first = run.activityId === run.id ? run : this.store.getRun(run.activityId);
        return {
            activityId: run.activityId,
            runId: run.id,
            title: first ? (this.store.getEvent(first.triggerEventId)?.text ?? null) : null,
        };
    }

    /**
     * 读取一次运行、它的全部步骤和加载的上下文。
     *
     * @param id - 运行编号。
     * @returns 运行、按序号排列的步骤和展开后的上下文；运行不存在时为 null，运行没有保存
     *   上下文时 `context` 为 null。
     */
    run(id: string): {
        readonly run: RunRecord;
        readonly steps: RunStepRecord[];
        readonly context: RunContext | null;
    } | null {
        const run = this.store.getRun(id);
        if (!run) {
            return null;
        }
        return {
            run,
            steps: this.store.listRunSteps(id),
            context: this.runContext(id),
        };
    }

    /**
     * 展开一次运行的上下文：所用段落中，截至这次运行写下的最后一条为止的对话记录。
     *
     * @param id - 运行编号。
     * @returns 展开后的上下文；运行没有保存上下文时为 null。
     */
    private runContext(id: string): RunContext | null {
        const prompt = this.store.getRunPrompt(id);
        if (!prompt) {
            return null;
        }
        const entries = this.store.listTranscript(prompt.segmentId);
        const last = entries.map((entry) => entry.runId).lastIndexOf(id);
        return {
            sections: prompt.sections,
            tools: prompt.tools,
            messages: entries.slice(0, last + 1).map((entry) => ({
                origin: entry.runId === id ? ('run' as const) : ('history' as const),
                message: entry.message,
            })),
        };
    }

    /**
     * 读取智能体时区下今天的 token 用量。
     *
     * @returns 今天的日期（`YYYY-MM-DD`）和用量。
     */
    usageToday(): DailyUsage & { readonly date: string } {
        const date = localDate(this.now(), this.options.profile.timezone);
        return { date, ...this.store.getDailyUsage(date) };
    }

    /** 主智能体使用的模型名。 */
    get model(): string {
        return this.options.model.model;
    }

    /** 步数与 token 上限。 */
    get limits(): AgentLimits {
        return this.options.limits;
    }

    /**
     * 订阅运行时的变化。
     *
     * @param listener - 收到变化时调用；抛出的错误会被记录，不影响其他订阅者。
     * @returns 取消订阅的函数。
     */
    subscribe(listener: (update: RuntimeUpdate) => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    /**
     * 等待没有运行在执行或等待启动。
     *
     * @returns 空闲时完成的 Promise。
     */
    idle(): Promise<void> {
        return this.scheduler.idle();
    }

    /**
     * 停止当前运行（对话里的人点了停止）：取消正在进行的模型请求，已完成的步骤和已发出的消息都保留。运行
     * 记为 `interrupted`，对话里留下一条停止记录，之后的运行会知道上一轮被中断了。还有
     * 未读消息时，接着开始下一次运行。
     *
     * @returns 有运行被停止时为 true；没有运行在执行时为 false。
     */
    interrupt(): boolean {
        return this.scheduler.interrupt();
    }

    /**
     * 服务启动时调用：把上次没能正常结束的运行记为 `interrupted`，在对话里说明，然后处理
     * 仍未读的消息。
     */
    recover(): void {
        for (const run of this.store.listActiveRuns()) {
            const finished = this.store.finishRun(
                run.id,
                {
                    status: 'interrupted',
                    error: { code: 'restart', message: '服务重启，本轮中断' },
                },
                this.now(),
            );
            this.emit({ type: 'run', run: finished });
            this.appendSystemEvent(run.channel, 'notice', '服务重启，上一轮没有完成');
        }
        this.tasks.recover();
        this.store.flush();
        this.scheduler.notify();
    }

    /** 停止调度；进行中的运行会被取消并记为 `interrupted`，最后把全部写入提交到磁盘。 */
    async stop(): Promise<void> {
        await this.scheduler.stop();
        this.store.flush();
    }

    /**
     * 执行一次运行，由调度器调用。
     *
     * 读取最早一条未读消息所在渠道的全部未读消息，创建运行并把它们标记为已读；准备好对话
     * 记录的当前段落（必要时修补和压缩），把读到的消息带上时间追加
     * 进去；然后以“系统提示词 + 当前段落的全部记录”执行主智能体循环，循环追加的每条消息
     * 也写进对话记录。被取消的运行记为 `interrupted`，`error` 说明是对方停止还是服务停止；
     * 对方停止时在对话里留下停止记录，也在对话记录里追加停止说明。失败时在对话里插一条
     * 系统提示。循环意外抛出的错误也会转成失败记录下来。
     *
     * @param handle - 调度器为这次运行创建的句柄。
     */
    private async executeRun(handle: RunHandle): Promise<void> {
        const unclaimed = this.store.listUnclaimedMessages();
        if (unclaimed.length === 0) {
            return;
        }
        const channel = unclaimed[0]!.channel;
        const batch = unclaimed.filter((event) => event.channel === channel);
        const channelAdapter = this.requireChannel(channel);
        const workspace = this.workspaceFor(channelAdapter);
        const sections = buildSystemSections({
            profile: this.options.profile,
            person: channelAdapter.person,
            channelLabel: channelAdapter.label,
            environment: [WORKSPACE_NOTE, this.options.environment ?? '']
                .filter(Boolean)
                .join('\n'),
        });
        const system: ModelMessage = {
            role: 'system',
            content: sections.map((section) => section.text).join('\n\n'),
        };
        const run = this.store.createRun(
            {
                lane: 'user',
                channel,
                triggerEventId: batch.at(-1)!.id,
                model: this.options.model.model,
                contextDigest: digestSections(sections),
                activityId: this.activityFor(batch),
            },
            this.now(),
        );
        this.emit({ type: 'run', run });
        const claimed = this.claim(
            run,
            batch.map((event) => event.id),
        );

        let segment: TranscriptSegment | null = null;
        let result: AgentLoopResult;
        try {
            const ready = await this.prepareSegment(run, system, handle.controller.signal);
            segment = ready;
            const active = this.tasks.activeLines();
            if (active.length > 0) {
                this.appendTranscript(ready, run, activeTasksMessage(active));
            }
            for (const event of claimed) {
                this.appendTranscript(ready, run, receivedMessage(event, this.timezone));
            }
            this.store.saveRunPrompt(run.id, {
                sections,
                tools: this.tools.specs(),
                segmentId: ready.id,
            });
            const transcript = this.store.listTranscript(ready.id);
            result = await runAgentLoop(
                {
                    run,
                    messages: [system, ...transcript.map((entry) => entry.message)],
                    signal: handle.controller.signal,
                },
                {
                    store: this.store,
                    model: this.options.model,
                    tools: this.tools,
                    limits: this.options.limits,
                    timezone: this.timezone,
                    now: this.now,
                    workspace,
                    files: this.options.files,
                    say: (target, draft) => this.say(handle, target, draft),
                    record: (target, message) => this.appendTranscript(ready, target, message),
                    takeNewMessages: (target) => this.takeNewMessages(target),
                },
            );
        } catch (error) {
            if (handle.controller.signal.aborted) {
                result = { status: 'interrupted', finalText: null };
            } else {
                result = {
                    status: 'failed',
                    finalText: null,
                    error: {
                        code: 'internal_error',
                        message: error instanceof Error ? error.message : String(error),
                    },
                };
                this.logError(`run ${run.id} failed unexpectedly`, error);
            }
        }

        const finished = this.store.finishRun(
            run.id,
            {
                status: result.status,
                finalText: result.finalText,
                error: runEndError(result, handle),
            },
            this.now(),
        );
        this.emit({ type: 'run', run: finished });
        if (result.status === 'failed') {
            this.notifyFailure(channel, result.error);
        }
        if (result.status === 'interrupted' && handle.abortReason === STOP_REQUESTED) {
            this.appendSystemEvent(channel, 'interrupt', '已停止本轮');
            if (segment) {
                this.appendTranscript(segment, run, interruptMessage(this.now(), this.timezone));
            }
        }
    }

    /**
     * 准备一段对话当前的对话记录段落。
     *
     * - 还没有对话记录时，开始第一个段落；
     * - 末尾有没有结果的工具调用（服务中途崩溃）时，补上结果；
     * - 系统提示词加当前段落超过压缩阈值时，先压缩，开始新段落。
     *
     * @param run - 当前运行，压缩记在它名下。
     * @param system - 系统提示词，压缩请求要用相同的前缀。
     * @param signal - 当前运行的取消信号。
     * @returns 这次运行要使用的段落。
     */
    private async prepareSegment(
        run: RunRecord,
        system: ModelMessage,
        signal: AbortSignal,
    ): Promise<TranscriptSegment> {
        const current = this.store.currentSegment(run.channel);
        if (!current) {
            return this.openSegment(run.channel, 'start', null, []);
        }
        let entries = this.store.listTranscript(current.id);
        const missing = missingToolResults(entries.map((entry) => entry.message));
        if (missing.length > 0) {
            for (const message of missing) {
                this.appendTranscript(current, null, message);
            }
            entries = this.store.listTranscript(current.id);
        }
        const tokens = [system, ...entries.map((entry) => entry.message)].reduce(
            (total, message) => total + messageTokens(message),
            0,
        );
        if (tokens <= this.options.compaction.thresholdTokens) {
            return current;
        }
        return this.compact(run, system, entries, tokens, signal);
    }

    /**
     * 压缩当前段落，开始新段落。
     *
     * 用和平时完全相同的系统提示词、工具和对话记录，在末尾追加压缩指令，请模型写摘要；这样
     * 这次请求也能命中提示词缓存。新段落依次是笔记快照、摘要和最近几轮的原文。模型调用
     * 失败或没有给出摘要时，退化为直接丢弃较早的记录。压缩记为当前运行的一个步骤，用量
     * 计入本轮和当天。
     *
     * @param run - 当前运行。
     * @param system - 系统提示词。
     * @param entries - 当前段落的全部记录。
     * @param tokensBefore - 压缩前的估算 tokens。
     * @param signal - 当前运行的取消信号；取消时抛出，运行记为中断。
     * @returns 新段落。
     * @throws 运行被取消时抛出。
     */
    private async compact(
        run: RunRecord,
        system: ModelMessage,
        entries: readonly TranscriptEntry[],
        tokensBefore: number,
        signal: AbortSignal,
    ): Promise<TranscriptSegment> {
        const messages = entries.map((entry) => entry.message);
        const startedAt = this.now();
        let summary: string | null = null;
        let error: RunError | null = null;
        let tokensIn = 0;
        let tokensOut = 0;
        try {
            const response = await this.options.model.complete(
                {
                    messages: [system, ...messages, { role: 'user', content: COMPACTION_PROMPT }],
                    tools: this.tools.specs(),
                    maxOutputTokens: this.options.limits.maxOutputTokens,
                },
                signal,
            );
            tokensIn = response.usage.inputTokens;
            tokensOut = response.usage.outputTokens;
            const text = response.text?.trim();
            if (response.toolCalls.length === 0 && text) {
                summary = text;
            } else {
                error = { code: 'compact_failed', message: '模型没有给出摘要，较早的记录直接丢弃' };
            }
        } catch (cause) {
            if (signal.aborted) {
                throw cause;
            }
            error = modelRunError(cause);
        }

        const start = keepFrom(messages, this.options.compaction.keepTokens);
        const kept = entries.slice(start);
        const next = this.openSegment(
            run.channel,
            summary ? 'compaction' : 'truncation',
            summary,
            kept.map((entry) => entry.message),
            kept.map((entry) => entry.runId),
        );
        this.store.transaction(() => {
            this.store.addRunUsage(run.id, tokensIn, tokensOut);
            this.store.addDailyUsage(localDate(startedAt, this.timezone), tokensIn, tokensOut);
            this.store.appendRunStep({
                runId: run.id,
                kind: 'compact',
                name: this.options.model.model,
                startedAt,
                durationMs: this.now() - startedAt,
                tokensIn,
                tokensOut,
                summary: summary
                    ? `压缩对话记录，保留最近 ${kept.length} 条`
                    : `直接丢弃较早的 ${start} 条记录`,
                detail: {
                    kind: 'compact',
                    summary,
                    tokensBefore,
                    kept: kept.length,
                    dropped: start,
                },
                error,
            });
        });
        return next;
    }

    /**
     * 开始一个新段落并写入开头的记录：笔记快照、摘要或省略说明（压缩时），以及保留的记录。
     *
     * @param conversation - 对话。
     * @param reason - 开始原因。
     * @param summary - 压缩摘要；第一次开始或摘要失败时为 null。
     * @param kept - 原样保留的记录。
     * @param keptRunIds - 保留记录原来所属的运行，与 `kept` 一一对应；省略时记为 null。
     * @returns 新段落。
     */
    private openSegment(
        conversation: string,
        reason: SegmentReason,
        summary: string | null,
        kept: readonly ModelMessage[],
        keptRunIds: readonly (string | null)[] = [],
    ): TranscriptSegment {
        return this.store.transaction(() => {
            const segment = this.store.startSegment({ conversation, reason }, this.now());
            const at = this.now();
            const append = (message: ModelMessage, runId: string | null = null): void => {
                this.store.appendTranscript({ segmentId: segment.id, runId, message }, at);
            };
            append(notesSnapshot(this.store.listRecentNotes(NOTES_IN_SNAPSHOT), this.timezone));
            if (summary) {
                append(summaryMessage(summary));
            } else if (reason === 'truncation') {
                append(truncationMessage());
            }
            kept.forEach((message, index) => append(message, keptRunIds[index] ?? null));
            return segment;
        });
    }

    /**
     * 在段落末尾追加一条对话记录。
     *
     * @param segment - 段落。
     * @param run - 写下它的运行；运行之外写入时为 null。
     * @param message - 交给模型的消息。
     */
    private appendTranscript(
        segment: TranscriptSegment,
        run: RunRecord | null,
        message: ModelMessage,
    ): void {
        this.store.appendTranscript(
            { segmentId: segment.id, runId: run?.id ?? null, message },
            this.now(),
        );
    }

    /** 智能体所在的时区。 */
    private get timezone(): string {
        return this.options.profile.timezone;
    }

    /**
     * 取出运行所属渠道的未读消息并标记为由这次运行读取，用于插话。
     *
     * @param run - 当前运行。
     * @returns 新读取的消息，带上收到的时间，按到达顺序排列。
     */
    private takeNewMessages(run: RunRecord): ModelMessage[] {
        const ids = this.store.listUnclaimedMessages(run.channel).map((event) => event.id);
        return this.claim(run, ids).map((event) => receivedMessage(event, this.timezone));
    }

    /**
     * 把消息标记为由某次运行读取，并推送变化，让界面把它们从未读改为已读。
     *
     * @param run - 读取消息的运行。
     * @param ids - 事件编号。
     * @returns 这次新标记的消息，按到达顺序排列。
     */
    private claim(run: RunRecord, ids: readonly string[]): CoreEventRecord[] {
        if (ids.length === 0) {
            return [];
        }
        const claimed = this.store.claimMessages(ids, run.id, this.now());
        for (const event of claimed) {
            this.emit({ type: 'event', event });
        }
        return claimed;
    }

    /**
     * 智能体发言：先登记发送，再写入状态为 `intent` 的发送记录并推送，然后提交到磁盘，最后
     * 交给渠道投递。先落盘再投递，重启后才能知道哪些消息已经交给了渠道。
     *
     * @param handle - 当前运行的句柄；运行已失效时登记会失败。
     * @param run - 当前运行。
     * @param draft - 消息内容。
     * @returns 发送记录。
     * @throws 运行已被停止或服务正在停止时抛出，此时不会写入任何记录。
     */
    private async say(
        handle: RunHandle,
        run: RunRecord,
        draft: OutboundDraft,
    ): Promise<OutboundRecord> {
        handle.assertActive();
        const outbound = this.store.createOutbound(
            { runId: run.id, channel: run.channel, ...draft },
            this.now(),
        );
        this.emit({ type: 'outbound', outbound });
        this.store.flush();
        await this.requireChannel(run.channel).deliver(outbound);
        return outbound;
    }

    /**
     * 任务通知：作为一条来源为 `task` 的未读消息写进对话，唤醒一次运行，并立即提交。
     *
     * @param channel - 派出任务的对话。
     * @param text - 通知正文。
     * @param ref - 通知对应的任务和轮次。
     */
    private receiveTaskNotice(channel: string, text: string, ref: TaskTurnRef): void {
        const { event } = this.store.appendEvent(
            { source: 'task', channel, kind: 'message', text, task: ref },
            this.now(),
        );
        this.emit({ type: 'event', event });
        this.store.flush();
        this.scheduler.notify();
    }

    /**
     * 一次运行归属的活动。读到的消息里有对方发来的，就自成一个新活动；只有任务通知时，
     * 归到第一条通知那一轮任务的发起者所在的活动。
     *
     * @param batch - 这次运行读取的未读消息。
     * @returns 活动编号；自成一个新活动时为 null。
     */
    private activityFor(batch: readonly CoreEventRecord[]): string | null {
        if (batch.some((event) => event.source !== 'task')) {
            return null;
        }
        for (const event of batch) {
            const ref = event.task;
            const turn = ref
                ? this.store.listTaskTurns(ref.taskId).find((item) => item.seq === ref.turn)
                : undefined;
            const starter = turn?.runId ? this.store.getRun(turn.runId) : null;
            if (starter) {
                return starter.activityId;
            }
        }
        return null;
    }

    /**
     * 和一个渠道上的人对话时的工作区，不存在时创建。
     *
     * @param channel - 渠道。
     * @returns 工作区的绝对路径。
     */
    private workspaceFor(channel: OutboundChannel): string {
        const dir = join(this.options.workspaceRoot, channel.person.id);
        mkdirSync(dir, { recursive: true });
        return dir;
    }

    /**
     * 运行失败时在对话里插一条系统提示，内容包括原因、HTTP 状态和提供方错误码。
     *
     * @param channel - 运行所属渠道。
     * @param error - 失败原因。
     */
    private notifyFailure(channel: string, error: RunError): void {
        const detail = [
            error.message,
            error.status ? `HTTP ${error.status}` : '',
            error.providerCode ?? '',
        ]
            .filter(Boolean)
            .join('，');
        this.appendSystemEvent(channel, 'notice', `本轮未完成：${detail}`);
    }

    /**
     * 在对话里追加一条系统事件并推送。
     *
     * @param channel - 渠道。
     * @param kind - `notice` 只显示在对话页上；`interrupt` 同时让后续运行的模型知道上一轮被
     *   停止。
     * @param text - 显示在对话页上的文字。
     */
    private appendSystemEvent(channel: string, kind: 'notice' | 'interrupt', text: string): void {
        const { event } = this.store.appendEvent(
            { source: 'system', channel, kind, text },
            this.now(),
        );
        this.emit({ type: 'event', event });
    }

    /**
     * 取出渠道。
     *
     * @param channel - 渠道名。
     * @returns 渠道。
     * @throws 渠道没有配置时抛出。
     */
    private requireChannel(channel: string): OutboundChannel {
        const adapter = this.options.channels[channel];
        if (!adapter) {
            throw new Error(`Channel ${channel} is not configured.`);
        }
        return adapter;
    }

    /**
     * 把变化推送给所有订阅者；单个订阅者出错不影响其他订阅者。
     *
     * @param update - 变化。
     */
    private emit(update: RuntimeUpdate): void {
        for (const listener of this.listeners) {
            try {
                listener(update);
            } catch (error) {
                this.logError('runtime listener failed', error);
            }
        }
    }

    /**
     * 记录内部错误。
     *
     * @param message - 说明发生了什么。
     * @param error - 原始错误。
     */
    private logError(message: string, error: unknown): void {
        this.options.logError?.(message, error);
    }
}

/**
 * 运行结束时要记录的原因。
 *
 * @param result - 主智能体循环的结果。
 * @param handle - 运行句柄，用来区分是对方停止还是服务停止。
 * @returns 失败时是失败原因；中断时说明是谁停止的；正常结束时为 null。
 */
function runEndError(result: AgentLoopResult, handle: RunHandle): RunError | null {
    if (result.status === 'failed') {
        return result.error;
    }
    if (result.status !== 'interrupted') {
        return null;
    }
    return handle.abortReason === STOP_REQUESTED
        ? { code: 'stop_requested', message: '对方停止了本轮' }
        : { code: 'shutdown', message: '服务停止，本轮中断' };
}

/**
 * 没有提供 `bash` 环境变量时使用的最小环境。
 *
 * @returns 只含 `PATH`、`HOME`、`LANG` 的环境变量。
 */
function minimalShellEnv(): NodeJS.ProcessEnv {
    const { PATH, HOME, LANG } = process.env;
    return { PATH, HOME, LANG };
}
