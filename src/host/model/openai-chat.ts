/**
 * OpenAI 兼容 Chat Completions 协议的模型客户端，实现 core 的 `ModelPort`。
 */
import {
    ModelInvocationError,
    type ContentPart,
    type MessageContent,
    type ModelMessage,
    type ModelPort,
    type ModelRequest,
    type ModelResponse,
    type ModelToolCall,
} from '../../core/model.js';

/** 模型客户端的配置。 */
export interface OpenAiChatOptions {
    /** 以 `/v1` 结尾的服务地址，例如本机的 magpie 网关。 */
    readonly baseUrl: string;
    /** 模型名。 */
    readonly model: string;
    /** API 密钥，以 Bearer 方式发送；省略时不带认证头。 */
    readonly apiKey?: string;
    /** 单次请求的超时（毫秒），包括等待和读取响应。 */
    readonly timeoutMs: number;
    /**
     * 把消息里的图片换成可以发给模型的地址（通常是 data URL）。省略时图片换成一行说明文字。
     *
     * @param part - 图片部分。
     * @returns 图片地址。
     */
    readonly imageUrl?: (part: Extract<ContentPart, { type: 'image' }>) => Promise<string>;
    /** 替换 `fetch`，用于测试。 */
    readonly fetch?: typeof fetch;
}

/**
 * 调用 OpenAI 兼容的 Chat Completions 接口，支持工具调用。
 *
 * 失败时抛出 `ModelInvocationError` 并区分阶段：连不上（`request`）、超时（`timeout`）、
 * 非 2xx 状态（`http`，带状态码和提供方错误码）、响应无法解析（`parse`）。调用方主动取消时
 * 直接抛出原始的取消错误。
 */
export class OpenAiChatModel implements ModelPort {
    /** 模型名。 */
    readonly model: string;
    /** 完整的请求地址，即 `baseUrl` 加 `/chat/completions`。 */
    private readonly endpoint: string;
    /** 实际使用的 `fetch`。 */
    private readonly fetchImpl: typeof fetch;

    /**
     * @param options - 服务地址、模型名、密钥和超时。
     */
    constructor(private readonly options: OpenAiChatOptions) {
        this.model = options.model;
        this.endpoint = `${options.baseUrl.replace(/\/+$/, '')}/chat/completions`;
        this.fetchImpl = options.fetch ?? fetch;
    }

    /**
     * 调用一次模型。
     *
     * @param request - 上下文、工具和输出上限；没有工具时不发送 `tools` 字段。
     * @param signal - 调用方的取消信号，和超时信号合并使用。
     * @returns 解析后的模型输出。
     * @throws `ModelInvocationError` 调用失败时抛出；调用方取消时抛出原始错误。
     */
    async complete(request: ModelRequest, signal: AbortSignal): Promise<ModelResponse> {
        const timeout = AbortSignal.timeout(this.options.timeoutMs);
        const body = {
            model: this.model,
            messages: await Promise.all(
                request.messages.map((message) => toWireMessage(message, this.options.imageUrl)),
            ),
            ...(request.tools.length > 0
                ? {
                      tools: request.tools.map((tool) => ({
                          type: 'function',
                          function: {
                              name: tool.name,
                              description: tool.description,
                              parameters: tool.parameters,
                          },
                      })),
                      tool_choice: 'auto',
                  }
                : {}),
            ...(request.maxOutputTokens ? { max_tokens: request.maxOutputTokens } : {}),
        };

        let response: Response;
        try {
            response = await this.fetchImpl(this.endpoint, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    ...(this.options.apiKey
                        ? { authorization: `Bearer ${this.options.apiKey}` }
                        : {}),
                },
                body: JSON.stringify(body),
                signal: AbortSignal.any([signal, timeout]),
            });
        } catch (error) {
            if (signal.aborted) {
                throw error;
            }
            if (timeout.aborted) {
                throw new ModelInvocationError({
                    stage: 'timeout',
                    message: `模型服务 ${this.options.timeoutMs} ms 内没有响应`,
                });
            }
            throw new ModelInvocationError({
                stage: 'request',
                message: `无法连接模型服务：${describeCause(error)}`,
            });
        }

        const raw = await readBody(response, signal);
        if (!response.ok) {
            const provider = providerError(raw);
            throw new ModelInvocationError({
                stage: 'http',
                status: response.status,
                ...(provider.code ? { providerCode: provider.code } : {}),
                message: provider.message
                    ? `模型服务返回错误：${provider.message}`
                    : `模型服务返回 HTTP ${response.status}`,
            });
        }
        return parseCompletion(raw);
    }
}

/**
 * 把 core 的消息转成 Chat Completions 的消息格式。
 *
 * @param message - core 的消息。
 * @param imageUrl - 把图片换成地址；省略时图片换成说明文字。
 * @returns 协议格式的消息；助手消息带 `tool_calls`，工具结果带 `tool_call_id`，图片写成
 *   `image_url` 部分。
 */
async function toWireMessage(
    message: ModelMessage,
    imageUrl: OpenAiChatOptions['imageUrl'],
): Promise<Record<string, unknown>> {
    switch (message.role) {
        case 'assistant':
            return {
                role: 'assistant',
                content: message.content,
                ...(message.toolCalls && message.toolCalls.length > 0
                    ? {
                          tool_calls: message.toolCalls.map((call) => ({
                              id: call.id,
                              type: 'function',
                              function: { name: call.name, arguments: call.arguments },
                          })),
                      }
                    : {}),
            };
        case 'tool':
            return {
                role: 'tool',
                tool_call_id: message.toolCallId,
                content: await toWireContent(message.content, imageUrl),
            };
        case 'user':
            return { role: 'user', content: await toWireContent(message.content, imageUrl) };
        default:
            return { role: message.role, content: message.content };
    }
}

/**
 * 把消息内容转成协议格式。
 *
 * @param content - 纯文字，或文字和图片混排。
 * @param imageUrl - 把图片换成地址；省略时图片换成说明文字。
 * @returns 纯文字原样返回；混排时返回 `text` 和 `image_url` 部分组成的数组。
 */
async function toWireContent(
    content: MessageContent,
    imageUrl: OpenAiChatOptions['imageUrl'],
): Promise<unknown> {
    if (typeof content === 'string') {
        return content;
    }
    return Promise.all(
        content.map(async (part) => {
            if (part.type === 'text') {
                return { type: 'text', text: part.text };
            }
            if (!imageUrl) {
                return { type: 'text', text: `[图片 ${part.fileId}，当前模型客户端不能发送图片]` };
            }
            return { type: 'image_url', image_url: { url: await imageUrl(part) } };
        }),
    );
}

/**
 * 读取响应正文。
 *
 * @param response - HTTP 响应。
 * @param signal - 调用方的取消信号。
 * @returns 正文文本。
 * @throws 读取中断时抛出阶段为 `request` 的 `ModelInvocationError`；调用方取消时抛出原始错误。
 */
async function readBody(response: Response, signal: AbortSignal): Promise<string> {
    try {
        return await response.text();
    } catch (error) {
        if (signal.aborted) {
            throw error;
        }
        throw new ModelInvocationError({
            stage: 'request',
            status: response.status,
            message: `读取模型响应失败：${describeCause(error)}`,
        });
    }
}

/**
 * 解析成功响应。
 *
 * @param raw - 响应正文。
 * @returns 文本、工具调用、用量（含缓存命中）和结束原因。
 * @throws 正文不是 JSON、缺少 `choices[0].message` 或工具调用缺少编号和名称时，抛出阶段为
 *   `parse` 的 `ModelInvocationError`。
 */
function parseCompletion(raw: string): ModelResponse {
    let payload: any;
    try {
        payload = JSON.parse(raw);
    } catch {
        throw new ModelInvocationError({ stage: 'parse', message: '模型响应不是合法 JSON' });
    }
    const choice = payload?.choices?.[0];
    const message = choice?.message;
    if (!message || typeof message !== 'object') {
        throw new ModelInvocationError({
            stage: 'parse',
            message: '模型响应缺少 choices[0].message',
        });
    }
    const toolCalls: ModelToolCall[] = [];
    for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
        const name = call?.function?.name;
        if (typeof call?.id !== 'string' || typeof name !== 'string') {
            throw new ModelInvocationError({
                stage: 'parse',
                message: '模型返回的工具调用缺少 id 或名称',
            });
        }
        const args = call.function.arguments;
        toolCalls.push({
            id: call.id,
            name,
            arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}),
        });
    }
    const cached = payload.usage?.prompt_tokens_details?.cached_tokens;
    return {
        text: typeof message.content === 'string' ? message.content : null,
        toolCalls,
        usage: {
            inputTokens: Number(payload.usage?.prompt_tokens ?? 0),
            outputTokens: Number(payload.usage?.completion_tokens ?? 0),
            ...(typeof cached === 'number' ? { cachedInputTokens: cached } : {}),
        },
        finishReason: typeof choice.finish_reason === 'string' ? choice.finish_reason : null,
    };
}

/**
 * 从错误响应里取出提供方的错误码和说明。
 *
 * @param raw - 错误响应正文。
 * @returns `code` 取 `error.code`，没有时取 `error.type`；`message` 最多保留 300 字符。
 *   正文不是预期格式时返回空对象。
 */
function providerError(raw: string): { code?: string; message?: string } {
    try {
        const error = JSON.parse(raw)?.error;
        if (!error || typeof error !== 'object') {
            return {};
        }
        const code =
            typeof error.code === 'string'
                ? error.code
                : typeof error.type === 'string'
                  ? error.type
                  : undefined;
        const message = typeof error.message === 'string' ? error.message.slice(0, 300) : undefined;
        return { ...(code ? { code } : {}), ...(message ? { message } : {}) };
    } catch {
        return {};
    }
}

/**
 * 描述网络错误，带上底层原因，例如 `fetch failed（ECONNREFUSED）`。
 *
 * @param error - `fetch` 或读取正文时抛出的错误。
 * @returns 错误说明；有底层原因时在括号里附上它的错误码或消息。
 */
function describeCause(error: unknown): string {
    if (!(error instanceof Error)) {
        return String(error);
    }
    const cause = (error as Error & { cause?: unknown }).cause;
    if (cause instanceof Error) {
        return `${error.message}（${(cause as Error & { code?: string }).code ?? cause.message}）`;
    }
    return error.message;
}
