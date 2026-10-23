/**
 * 外循环与模型之间的接口。
 *
 * core 只通过 {@link ModelPort} 调用模型，不关心具体提供方和协议；宿主负责实现，
 * 例如 `src/host/model/openai-chat.ts`。
 */

/** 模型请求的一次工具调用。 */
export interface ModelToolCall {
    /** 提供方分配的调用编号；工具结果用它和这次调用对应起来。 */
    readonly id: string;
    /** 工具名。 */
    readonly name: string;
    /** 模型给出的原始 JSON 参数文本，由工具注册表负责校验。 */
    readonly arguments: string;
}

/**
 * 消息里的一部分内容。
 *
 * - `text`：文字。
 * - `image`：文件库里的一张图片，只记文件编号。交给模型之前由宿主读出图片，必要时缩小；
 *   同一个文件每次读出的结果相同，对话记录因此不变，提示词缓存照常命中。
 */
export type ContentPart =
    | { readonly type: 'text'; readonly text: string }
    | { readonly type: 'image'; readonly fileId: string; readonly mime: string };

/** 用户消息和工具结果的内容：纯文字，或者文字和图片混排。 */
export type MessageContent = string | readonly ContentPart[];

/**
 * 发给模型的一条消息。
 *
 * - `system`：系统提示词。
 * - `user`：对方说的话，可以带图片。
 * - `assistant`：智能体之前的输出，可以带工具调用。
 * - `tool`：工具执行结果，`toolCallId` 对应 {@link ModelToolCall.id}；可以带图片，例如 `read`
 *   读出的图片。
 */
export type ModelMessage =
    | { readonly role: 'system'; readonly content: string }
    | { readonly role: 'user'; readonly content: MessageContent }
    | {
          readonly role: 'assistant';
          readonly content: string | null;
          readonly toolCalls?: readonly ModelToolCall[];
      }
    | { readonly role: 'tool'; readonly toolCallId: string; readonly content: MessageContent };

/**
 * 取出消息内容里的文字，图片记作 `[图片]`。用于估算长度、判断系统说明和显示摘要。
 *
 * @param content - 消息内容；助手消息没有文字时为 null。
 * @returns 文字；没有内容时为空字符串。
 */
export function contentText(content: MessageContent | null): string {
    if (content === null) {
        return '';
    }
    if (typeof content === 'string') {
        return content;
    }
    return content.map((part) => (part.type === 'text' ? part.text : '[图片]')).join('\n');
}

/**
 * 取出消息内容里的图片。
 *
 * @param content - 消息内容。
 * @returns 图片部分；纯文字或没有内容时为空数组。
 */
export function contentImages(
    content: MessageContent | null,
): Extract<ContentPart, { type: 'image' }>[] {
    if (content === null || typeof content === 'string') {
        return [];
    }
    return content.filter(
        (part): part is Extract<ContentPart, { type: 'image' }> => part.type === 'image',
    );
}

/** 提供给模型的工具说明。 */
export interface ModelToolSpec {
    /** 工具名。 */
    readonly name: string;
    /** 告诉模型这个工具做什么、什么时候用。 */
    readonly description: string;
    /** 参数的 JSON Schema。 */
    readonly parameters: Readonly<Record<string, unknown>>;
}

/** 一次模型调用的请求。 */
export interface ModelRequest {
    /** 按顺序排列的完整上下文。 */
    readonly messages: readonly ModelMessage[];
    /** 本次允许模型调用的工具。 */
    readonly tools: readonly ModelToolSpec[];
    /** 输出 token 上限；省略时用提供方默认值。 */
    readonly maxOutputTokens?: number;
}

/** 一次模型调用的 token 用量。 */
export interface ModelUsage {
    /** 输入 tokens。 */
    readonly inputTokens: number;
    /** 输出 tokens。 */
    readonly outputTokens: number;
    /** 命中提供方提示词缓存的输入 tokens；提供方不报告时省略。 */
    readonly cachedInputTokens?: number;
}

/** 一次模型调用的结果。 */
export interface ModelResponse {
    /** 模型输出的文本；只调用工具时可能为 null。 */
    readonly text: string | null;
    /** 模型请求的工具调用；为空表示模型不再需要工具。 */
    readonly toolCalls: readonly ModelToolCall[];
    /** token 用量。 */
    readonly usage: ModelUsage;
    /** 结束原因，例如 `stop`、`tool_calls`、`length`；提供方未给出时为 null。 */
    readonly finishReason: string | null;
}

/** core 调用模型的唯一入口；具体提供方和协议由宿主决定。 */
export interface ModelPort {
    /** 模型名，会记录到每次运行和每个模型步骤上。 */
    readonly model: string;

    /**
     * 调用一次模型。
     *
     * @param request - 上下文、工具和输出上限。
     * @param signal - 取消信号；触发后应尽快放弃请求。
     * @returns 模型的输出。
     * @throws {@link ModelInvocationError} 调用失败时抛出，带有失败阶段和上游错误信息。
     */
    complete(request: ModelRequest, signal: AbortSignal): Promise<ModelResponse>;
}

/**
 * 模型调用失败的阶段。
 *
 * - `request`：请求没有发出去或连接中断。
 * - `timeout`：超过等待时间。
 * - `http`：上游返回了非 2xx 状态。
 * - `parse`：响应无法解析。
 */
export type ModelFailureStage = 'request' | 'timeout' | 'http' | 'parse';

/** 模型调用失败的详细信息，已经脱敏。 */
export interface ModelFailure {
    /** 失败阶段。 */
    readonly stage: ModelFailureStage;
    /** 给人看的错误说明。 */
    readonly message: string;
    /** 上游 HTTP 状态码。 */
    readonly status?: number;
    /** 上游提供方的错误码。 */
    readonly providerCode?: string;
}

/** 模型端口抛出的错误，让循环能如实报告失败阶段、HTTP 状态和提供方错误码。 */
export class ModelInvocationError extends Error {
    /**
     * @param failure - 失败详情；`message` 同时作为错误消息。
     */
    constructor(readonly failure: ModelFailure) {
        super(failure.message);
        this.name = 'ModelInvocationError';
    }
}
