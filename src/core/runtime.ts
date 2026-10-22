/**
 * 外循环运行时：接收消息、调度运行、把智能体的发言送到渠道，并向界面推送变化。
 *
 * 这是 core 对宿主暴露的唯一入口；宿主只需要提供存储、模型和渠道。
 */
import {
    buildSystemSections,
    digestSections,
    historyMessage,
    historyRef,
    localDate,
    selectHistory,
    type AgentProfile,
    type Person,
} from './agent/context.js';
import type { AgentLimits } from './agent/limits.js';
import { runAgentLoop, type AgentLoopResult } from './agent/loop.js';
import type { ModelPort } from './model.js';
import { RunHandle, STOP_REQUESTED, TurnScheduler } from './scheduler/scheduler.js';
import type {
    ConversationItem,
    CoreEventRecord,
    CoreStore,
    DailyUsage,
    OutboundRecord,
    RunContext,
    RunError,
    RunRecord,
    RunStepRecord,
} from './store/types.js';
import { noteTools, sendTool } from './tools/builtin.js';
import { ToolRegistry, type AgentTool } from './tools/registry.js';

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
 */
export type RuntimeUpdate =
    | { readonly type: 'event'; readonly event: CoreEventRecord }
    | { readonly type: 'outbound'; readonly outbound: OutboundRecord }
    | { readonly type: 'run'; readonly run: RunRecord };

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
    /** 每次提示词里对话历史的估算 token 上限。 */
    readonly historyTokenBudget: number;
    /** 裁剪前从存储读取的对话条数，默认 200。 */
    readonly historyItemLimit?: number;
    /** 模型整轮都没调用 `send` 时，是否把它最后的文本代为发出。 */
    readonly fallbackSend: boolean;
    /** 内置工具之外的额外工具，主要用于测试。 */
    readonly extraTools?: readonly AgentTool<any>[];
    /** 取当前时间（毫秒），默认 `Date.now`。 */
    readonly now?: () => number;
    /** 记录运行时内部错误；省略时忽略。 */
    readonly logError?: (message: string, error: unknown) => void;
}

/** 放进系统提示词的近期笔记条数。 */
const NOTES_IN_PROMPT = 12;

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
    /** 变化的订阅者。 */
    private readonly listeners = new Set<(update: RuntimeUpdate) => void>();

    /**
     * @param options - 部件与配置。
     * @throws 额外工具与内置工具重名时抛出。
     */
    constructor(private readonly options: AgentRuntimeOptions) {
        this.store = options.store;
        this.now = options.now ?? Date.now;
        this.tools = new ToolRegistry([
            sendTool,
            ...noteTools(options.store, options.profile.timezone),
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
     * @param input - `channel` 是渠道，`text` 是正文，`clientMessageId` 是客户端生成的去重编号。
     * @returns 落库的事件。
     * @throws 渠道没有配置时抛出。
     */
    receiveMessage(input: {
        readonly channel: string;
        readonly text: string;
        readonly clientMessageId: string;
    }): CoreEventRecord {
        this.requireChannel(input.channel);
        const { event, created } = this.store.appendEvent(
            {
                source: 'person',
                channel: input.channel,
                kind: 'message',
                text: input.text,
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
     * 分页读取运行，最新的在前。
     *
     * @param limit - 每页条数。
     * @param before - 上一页最后一次运行的编号；省略时从最新开始。
     * @returns 本页的运行。
     */
    runs(limit: number, before?: string): RunRecord[] {
        return this.store.listRuns(limit, before);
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
     * 展开一次运行的上下文：把对话历史转成交给模型的消息，后面接运行中追加的消息。
     *
     * @param id - 运行编号。
     * @returns 展开后的上下文；运行没有保存上下文时为 null。
     */
    private runContext(id: string): RunContext | null {
        const prompt = this.store.getRunPrompt(id);
        if (!prompt) {
            return null;
        }
        const history = prompt.history.flatMap((item) => {
            const message = historyMessage(item);
            return message ? [{ origin: 'history' as const, message }] : [];
        });
        const added = prompt.messages.map((message) => ({ origin: 'run' as const, message }));
        return {
            sections: prompt.sections,
            tools: prompt.tools,
            messages: [...history, ...added],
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
     * 读取最早一条未读消息所在渠道的全部未读消息，创建运行并把它们标记为已读，再组装系统
     * 提示词和对话历史，执行主智能体循环，最后写入运行结果。被取消的运行记为
     * `interrupted`，`error` 说明是对方停止还是服务停止；对方停止时在对话里留下停止记录。
     * 失败时在对话里插一条系统提示。循环意外抛出的错误也会转成失败记录下来。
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
        const startedAt = this.now();
        const sections = buildSystemSections({
            profile: this.options.profile,
            person: channelAdapter.person,
            channelLabel: channelAdapter.label,
            notes: this.store.listRecentNotes(NOTES_IN_PROMPT),
            now: startedAt,
        });
        const run = this.store.createRun(
            {
                lane: 'user',
                channel,
                triggerEventId: batch.at(-1)!.id,
                model: this.options.model.model,
                contextDigest: digestSections(sections),
            },
            startedAt,
        );
        this.emit({ type: 'run', run });
        this.claim(
            run,
            batch.map((event) => event.id),
        );
        const historyItems = selectHistory(
            this.store.listHistory(channel, this.options.historyItemLimit ?? 200),
            this.options.historyTokenBudget,
        );
        this.store.saveRunPrompt(run.id, {
            sections,
            tools: this.tools.specs(),
            history: historyItems.map(historyRef),
        });
        const history = historyItems.map((item) => historyMessage(item)!);

        let result: AgentLoopResult;
        try {
            result = await runAgentLoop(
                {
                    run,
                    messages: [
                        {
                            role: 'system',
                            content: sections.map((section) => section.text).join('\n\n'),
                        },
                        ...history,
                    ],
                    signal: handle.controller.signal,
                    fallbackSend: this.options.fallbackSend,
                },
                {
                    store: this.store,
                    model: this.options.model,
                    tools: this.tools,
                    limits: this.options.limits,
                    timezone: this.options.profile.timezone,
                    now: this.now,
                    say: (target, text) => this.say(handle, target, text),
                    takeNewMessages: (target) => this.takeNewMessages(target),
                },
            );
        } catch (error) {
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
        }
    }

    /**
     * 取出运行所属渠道的未读消息并标记为由这次运行读取，用于插话。
     *
     * @param run - 当前运行。
     * @returns 新读取的消息正文，按到达顺序排列。
     */
    private takeNewMessages(run: RunRecord): string[] {
        const ids = this.store.listUnclaimedMessages(run.channel).map((event) => event.id);
        return this.claim(run, ids).map((event) => event.text);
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
     * @param text - 消息正文。
     * @returns 发送记录。
     * @throws 运行已被停止或服务正在停止时抛出，此时不会写入任何记录。
     */
    private async say(handle: RunHandle, run: RunRecord, text: string): Promise<OutboundRecord> {
        handle.assertActive();
        const outbound = this.store.createOutbound(
            { runId: run.id, channel: run.channel, text },
            this.now(),
        );
        this.emit({ type: 'outbound', outbound });
        this.store.flush();
        await this.requireChannel(run.channel).deliver(outbound);
        return outbound;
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
