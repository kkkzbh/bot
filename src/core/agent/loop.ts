/**
 * 主智能体循环：一次运行内"调用模型 → 执行工具 → 再调用模型"的过程。
 */
import type { FileLibrary } from '../files.js';
import {
    contentText,
    ModelInvocationError,
    type ModelMessage,
    type ModelPort,
    type ModelResponse,
} from '../model.js';
import type {
    CoreStore,
    OutboundDraft,
    OutboundRecord,
    RunError,
    RunRecord,
} from '../store/types.js';
import type { ToolRegistry } from '../tools/registry.js';
import { localDate } from './context.js';
import type { AgentLimits } from './limits.js';

/** 一次运行的输入。 */
export interface AgentLoopInput {
    /** 已经创建好的运行记录。 */
    readonly run: RunRecord;
    /** 初始上下文：系统提示词加当前段落的对话记录。循环会在副本上追加新消息。 */
    readonly messages: readonly ModelMessage[];
    /** 取消信号；触发后不再发起新的模型调用，进行中的模型调用会被取消。 */
    readonly signal: AbortSignal;
}

/** 循环依赖的外部部件，由运行时注入，测试中可以替换。 */
export interface AgentLoopDeps {
    /** 记录步骤和用量的存储。 */
    readonly store: CoreStore;
    /** 要调用的模型。 */
    readonly model: ModelPort;
    /** 本次运行可用的工具。 */
    readonly tools: ToolRegistry;
    /** 步数与 token 上限。 */
    readonly limits: AgentLimits;
    /** 智能体的时区，用来确定每日用量算在哪一天。 */
    readonly timezone: string;
    /** 取当前时间（毫秒）。 */
    readonly now: () => number;
    /** 和这个人对话时的工作区目录。 */
    readonly workspace: string;
    /** 文件库。 */
    readonly files: FileLibrary;
    /** 向运行所属渠道发出一条消息，返回发送记录；运行已失效时抛出。 */
    readonly say: (run: RunRecord, draft: OutboundDraft) => Promise<OutboundRecord>;
    /**
     * 把一条追加到上下文的消息写进对话记录。上下文里追加的每条消息都要经过这里，下一次
     * 运行才能原样看到。
     */
    readonly record: (run: RunRecord, message: ModelMessage) => void;
    /**
     * 取出运行期间新到的消息并标记为已读，返回渲染好的消息（带时间前缀，按到达顺序）。
     * 在每批工具执行完后调用，用于插话。
     */
    readonly takeNewMessages: (run: RunRecord) => readonly ModelMessage[];
}

/**
 * 一次运行的结果。`finalText` 是模型最后写下的文字。对外说话只能用 `send`，这段文字对方
 * 看不到，只留在对话记录和活动页里。
 *
 * - `completed`：正常结束。
 * - `interrupted`：取消信号触发，运行提前结束；由调用方判断是对方停止还是服务停止。
 * - `failed`：模型调用失败或碰到上限，`error` 说明原因。
 */
export type AgentLoopResult =
    | { readonly status: 'completed'; readonly finalText: string | null }
    | { readonly status: 'interrupted'; readonly finalText: string | null }
    | { readonly status: 'failed'; readonly finalText: string | null; readonly error: RunError };

/**
 * 执行一次运行：调用模型、执行它请求的工具、把结果交回模型，如此反复。
 *
 * 以下任一情况发生时结束：
 * - 某个工具要求结束本轮（`send` 设置了 `end_turn`），并且没有新到的消息；
 * - 模型不再请求工具。这时新到的消息留给下一次运行；
 * - 碰到步数、单轮 token 或每日 token 上限；
 * - 取消信号触发。进行中的模型调用会被取消，已经开始执行的工具允许跑完。
 *
 * 插话：每批工具执行完后，把运行期间新到的消息作为 user 消息追加到上下文，记录一个
 * 插话步骤，再继续调用模型。正在进行的模型调用和工具都不会因新消息而中断。
 *
 * 每次模型调用前都检查预算；每个模型调用、工具执行和插话都记录为一个运行步骤。
 *
 * @param input - 运行、初始上下文和取消信号。
 * @param deps - 存储、模型、工具、上限等外部部件。
 * @returns 运行结果；模型和预算错误都转成 `failed` 返回，不会抛出。
 */
export async function runAgentLoop(
    input: AgentLoopInput,
    deps: AgentLoopDeps,
): Promise<AgentLoopResult> {
    const { run, signal } = input;
    const messages: ModelMessage[] = [...input.messages];
    const toolSpecs = deps.tools.specs();
    let finalText: string | null = null;
    let spent = 0;

    /** 把一条消息追加到上下文，同时写进对话记录。 */
    const record = (message: ModelMessage): void => {
        messages.push(message);
        deps.record(run, message);
    };

    /** 以当前运行的身份发出一条消息。 */
    const say = (draft: OutboundDraft): Promise<OutboundRecord> => deps.say(run, draft);

    for (let step = 0; step < deps.limits.maxSteps; step += 1) {
        if (signal.aborted) {
            return { status: 'interrupted', finalText };
        }
        const budgetError = checkBudget(deps, spent);
        if (budgetError) {
            return { status: 'failed', finalText, error: budgetError };
        }

        const startedAt = deps.now();
        const inputMessages = messages.length;
        let response: ModelResponse;
        try {
            response = await deps.model.complete(
                { messages, tools: toolSpecs, maxOutputTokens: deps.limits.maxOutputTokens },
                signal,
            );
        } catch (error) {
            if (signal.aborted) {
                return { status: 'interrupted', finalText };
            }
            const runError = modelRunError(error);
            deps.store.appendRunStep({
                runId: run.id,
                kind: 'model',
                name: deps.model.model,
                startedAt,
                durationMs: deps.now() - startedAt,
                tokensIn: 0,
                tokensOut: 0,
                summary: '模型调用失败',
                detail: null,
                error: runError,
            });
            return { status: 'failed', finalText, error: runError };
        }

        const { inputTokens, outputTokens } = response.usage;
        spent += inputTokens + outputTokens;
        deps.store.transaction(() => {
            deps.store.addRunUsage(run.id, inputTokens, outputTokens);
            deps.store.addDailyUsage(
                localDate(startedAt, deps.timezone),
                inputTokens,
                outputTokens,
            );
            deps.store.appendRunStep({
                runId: run.id,
                kind: 'model',
                name: deps.model.model,
                startedAt,
                durationMs: deps.now() - startedAt,
                tokensIn: inputTokens,
                tokensOut: outputTokens,
                summary: describeResponse(response),
                detail: {
                    kind: 'model',
                    text: response.text?.trim() ? response.text.trim() : null,
                    toolCalls: response.toolCalls.map((call) => ({
                        name: call.name,
                        arguments: parseArguments(call.arguments),
                    })),
                    finishReason: response.finishReason,
                    cachedInputTokens: response.usage.cachedInputTokens ?? null,
                    inputMessages,
                },
                error: null,
            });
        });

        const text = response.text?.trim() ? response.text.trim() : null;
        if (text) {
            finalText = text;
        }
        if (response.toolCalls.length === 0) {
            if (text) {
                record({ role: 'assistant', content: response.text });
            }
            break;
        }

        record({ role: 'assistant', content: response.text, toolCalls: response.toolCalls });
        let endTurn = false;
        for (const call of response.toolCalls) {
            const toolStartedAt = deps.now();
            const result = await deps.tools.invoke(call, {
                run,
                signal,
                now: deps.now,
                workspace: deps.workspace,
                files: deps.files,
                say,
            });
            deps.store.appendRunStep({
                runId: run.id,
                kind: 'tool',
                name: call.name,
                startedAt: toolStartedAt,
                durationMs: deps.now() - toolStartedAt,
                tokensIn: 0,
                tokensOut: 0,
                summary: truncate(result.content, 500),
                detail: {
                    kind: 'tool',
                    result: truncate(result.content, 4000),
                },
                error: result.error
                    ? { code: result.error.code, message: result.error.message }
                    : null,
            });
            record({
                role: 'tool',
                toolCallId: call.id,
                content:
                    result.images.length > 0
                        ? [{ type: 'text', text: result.content }, ...result.images]
                        : result.content,
            });
            endTurn ||= result.endTurn;
        }
        if (signal.aborted) {
            return { status: 'interrupted', finalText };
        }
        const steered = steer(input, deps, record);
        if (endTurn && steered === 0) {
            return { status: 'completed', finalText };
        }
        if (step === deps.limits.maxSteps - 1) {
            return {
                status: 'failed',
                finalText,
                error: {
                    code: 'step_limit',
                    message: `本轮超过 ${deps.limits.maxSteps} 步仍未结束。`,
                },
            };
        }
    }

    return { status: 'completed', finalText };
}

/**
 * 把运行期间新到的消息插进上下文，并记录一个插话步骤。
 *
 * @param input - 当前运行。
 * @param deps - 用来取出新消息和记录步骤。
 * @param record - 把一条消息追加到上下文末尾；新消息作为 user 消息追加。
 * @returns 插入的消息条数；没有新消息时为 0，也不记录步骤。
 */
function steer(
    input: AgentLoopInput,
    deps: AgentLoopDeps,
    record: (message: ModelMessage) => void,
): number {
    const incoming = deps.takeNewMessages(input.run);
    if (incoming.length === 0) {
        return 0;
    }
    const at = deps.now();
    for (const message of incoming) {
        record(message);
    }
    const texts = incoming.map((message) => contentText(message.content));
    deps.store.appendRunStep({
        runId: input.run.id,
        kind: 'steer',
        name: null,
        startedAt: at,
        durationMs: 0,
        tokensIn: 0,
        tokensOut: 0,
        summary: `插入对方的 ${texts.length} 条新消息`,
        detail: {
            kind: 'steer',
            messages: texts,
        },
        error: null,
    });
    return texts.length;
}

/**
 * 检查本轮和当天的 token 预算是否已经用完。
 *
 * @param deps - 提供上限、存储和时区。
 * @param spentThisRun - 本轮已经用掉的输入加输出 tokens。
 * @returns 超出时返回 `run_token_limit` 或 `daily_token_limit` 错误；未超出时返回 null。
 */
function checkBudget(deps: AgentLoopDeps, spentThisRun: number): RunError | null {
    if (spentThisRun >= deps.limits.runTokenLimit) {
        return {
            code: 'run_token_limit',
            message: `本轮已用 ${spentThisRun} tokens，达到单轮上限 ${deps.limits.runTokenLimit}。`,
        };
    }
    const usage = deps.store.getDailyUsage(localDate(deps.now(), deps.timezone));
    const today = usage.tokensIn + usage.tokensOut;
    if (today >= deps.limits.dailyTokenLimit) {
        return {
            code: 'daily_token_limit',
            message: `今日已用 ${today} tokens，达到每日上限 ${deps.limits.dailyTokenLimit}。`,
        };
    }
    return null;
}

/**
 * 把模型调用抛出的错误转成运行错误，保留失败阶段、HTTP 状态和提供方错误码。
 *
 * @param error - 模型端口抛出的错误。
 * @returns 错误代码为 `model_failed` 的运行错误；不是 {@link ModelInvocationError} 时，
 *   阶段记为 `request`。
 */
export function modelRunError(error: unknown): RunError {
    if (error instanceof ModelInvocationError) {
        const { stage, message, status, providerCode } = error.failure;
        return {
            code: 'model_failed',
            stage,
            message,
            ...(status === undefined ? {} : { status }),
            ...(providerCode === undefined ? {} : { providerCode }),
        };
    }
    return {
        code: 'model_failed',
        stage: 'request',
        message: error instanceof Error ? error.message : String(error),
    };
}

/**
 * 为模型步骤生成一行摘要。
 *
 * @param response - 模型输出。
 * @returns 例如 `调用 send；文本：好的`；既没有工具调用也没有文本时为 `无输出`。
 */
function describeResponse(response: ModelResponse): string {
    const calls = response.toolCalls.map((call) => call.name);
    const parts = [];
    if (calls.length > 0) {
        parts.push(`调用 ${calls.join('、')}`);
    }
    if (response.text?.trim()) {
        parts.push(`文本：${truncate(response.text.trim(), 200)}`);
    }
    if (parts.length === 0) {
        parts.push('无输出');
    }
    return parts.join('；');
}

/**
 * 解析工具参数用于记录。模型给出的参数不是合法 JSON 时，保留原文，活动页仍然能看到。
 *
 * @param raw - 模型给出的参数文本。
 * @returns 解析后的值；解析失败时返回原文。
 */
function parseArguments(raw: string): unknown {
    try {
        return JSON.parse(raw);
    } catch {
        return raw;
    }
}

/**
 * 截断过长的文本。
 *
 * @param text - 原文。
 * @param limit - 最多保留的字符数。
 * @returns 不超过 `limit` 时原样返回；超过时截断并加上省略号。
 */
function truncate(text: string, limit: number): string {
    return text.length > limit ? `${text.slice(0, limit)}…` : text;
}
