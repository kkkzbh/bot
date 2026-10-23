/**
 * 外循环测试共用的替身与辅助函数：按剧本回答的模型、记录投递的渠道、内存数据库上的运行时。
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentProfile, Person } from '../../src/core/agent/context.js';
import { FileLibrary } from '../../src/core/files.js';
import {
    contentText,
    type ModelPort,
    type ModelRequest,
    type ModelResponse,
    type ModelToolCall,
} from '../../src/core/model.js';
import {
    AgentRuntime,
    type AgentRuntimeOptions,
    type OutboundChannel,
} from '../../src/core/runtime.js';
import type { OutboundRecord } from '../../src/core/store/types.js';
import { SqliteCoreStore } from '../../src/host/sqlite-store.js';
import { createTemporaryDirectory } from '../support/temporary-directory.js';

/** 测试用的人设，时区固定为上海。 */
export const PROFILE: AgentProfile = {
    name: '小祥',
    persona: '你是小祥。说话简洁。',
    timezone: 'Asia/Shanghai',
};

/** 测试渠道上和它说话的人。 */
export const PERSON: Person = { id: 'tester', name: '阿明', notes: '喜欢简短的回答。' };

/** 剧本中的一步：收到请求时给出模型响应，可以是异步的。 */
type Responder = (
    request: ModelRequest,
    signal: AbortSignal,
) => ModelResponse | Promise<ModelResponse>;

/** 按剧本依次回答的模型，并记下收到的每个请求。 */
export class ScriptedModel implements ModelPort {
    /** 模型名。 */
    readonly model = 'scripted-model';
    /** 收到的请求，每个都是快照，不受循环后续修改影响。 */
    readonly requests: ModelRequest[] = [];
    /** 尚未用到的剧本。 */
    private readonly script: Responder[] = [];

    /**
     * 追加剧本。
     *
     * @param responders - 按顺序回答后续请求。
     * @returns 自身，便于链式调用。
     */
    respond(...responders: Responder[]): this {
        this.script.push(...responders);
        return this;
    }

    /**
     * 记下请求并用剧本的下一步回答。
     *
     * @param request - 请求。
     * @param signal - 取消信号，交给剧本处理。
     * @returns 剧本给出的响应。
     * @throws 剧本已经用完时抛出，说明代码比预期多调用了模型。
     */
    async complete(request: ModelRequest, signal: AbortSignal): Promise<ModelResponse> {
        this.requests.push({ ...request, messages: [...request.messages] });
        const next = this.script.shift();
        if (!next) {
            throw new Error(`ScriptedModel has no response for request ${this.requests.length}.`);
        }
        return next(request, signal);
    }
}

/** 工具调用编号的计数器。 */
let callSeq = 0;

/**
 * 构造一次工具调用。
 *
 * @param name - 工具名。
 * @param args - 参数，会序列化成 JSON 文本。
 * @returns 工具调用，编号自动递增。
 */
export function toolCall(name: string, args: Record<string, unknown>): ModelToolCall {
    callSeq += 1;
    return { id: `call-${callSeq}`, name, arguments: JSON.stringify(args) };
}

/**
 * 只调用工具、不输出文本的响应，用量固定为输入 100、输出 10。
 *
 * @param calls - 工具调用。
 * @returns 剧本中的一步。
 */
export function reply(...calls: ModelToolCall[]): Responder {
    return () => ({
        text: null,
        toolCalls: calls,
        usage: { inputTokens: 100, outputTokens: 10 },
        finishReason: 'tool_calls',
    });
}

/**
 * 调用 `send` 发出一条或几条消息并结束本轮的响应。
 *
 * @param messages - 要发的消息，每一项是一条。
 * @returns 剧本中的一步。
 */
export function say(...messages: string[]): Responder {
    return reply(toolCall('send', { messages, end_turn: true }));
}

/**
 * 只输出文本、不调用工具的响应。这段文本不会发给对方。
 *
 * @param text - 输出的文本。
 * @returns 剧本中的一步。
 */
export function plainText(text: string): Responder {
    return () => ({
        text,
        toolCalls: [],
        usage: { inputTokens: 100, outputTokens: 10 },
        finishReason: 'stop',
    });
}

/**
 * 让一步剧本先挂起，等测试放行后再回答；运行被取消时像真实客户端一样以错误结束。用于在
 * 运行进行中插入新消息。
 *
 * @param responder - 放行后使用的响应。
 * @returns `responder` 是挂起的剧本步骤，`release` 用来放行。
 */
export function held(responder: Responder): { readonly responder: Responder; release(): void } {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    return {
        release: () => release(),
        responder: (request, signal) =>
            new Promise<ModelResponse>((resolve, reject) => {
                signal.addEventListener('abort', () => reject(new Error('aborted')), {
                    once: true,
                });
                void gate.then(async () => resolve(await responder(request, signal)));
            }),
    };
}

/** 记录所有投递的渠道。 */
export class RecordingChannel implements OutboundChannel {
    /** 渠道说明。 */
    readonly label = '测试渠道';
    /** 测试渠道上和它说话的人。 */
    readonly person = PERSON;
    /** 按投递顺序记录的发送记录。 */
    readonly delivered: OutboundRecord[] = [];

    /**
     * 记录一次投递。
     *
     * @param outbound - 发送记录。
     */
    async deliver(outbound: OutboundRecord): Promise<void> {
        this.delivered.push(outbound);
    }
}

/**
 * 在内存数据库上创建运行时，渠道名为 `web`。文件库和工作区放在 `.runtime/tmp/` 下一个新的
 * 临时目录里，用例结束后删除。
 *
 * @param model - 要使用的模型，通常是 {@link ScriptedModel}。
 * @param overrides - 覆盖默认配置。
 * @returns 运行时、存储、记录投递的渠道、文件库和临时目录。
 */
export function createRuntime(model: ModelPort, overrides: Partial<AgentRuntimeOptions> = {}) {
    const store = new SqliteCoreStore(':memory:');
    const channel = new RecordingChannel();
    const root = createTemporaryDirectory('core-runtime-');
    const files = new FileLibrary(store, join(root, 'files'));
    const runtime = new AgentRuntime({
        store,
        model,
        channels: { web: channel },
        profile: PROFILE,
        files,
        workspaceRoot: join(root, 'workspace'),
        limits: {
            maxSteps: 8,
            maxOutputTokens: 1024,
            runTokenLimit: 100_000,
            dailyTokenLimit: 1_000_000,
        },
        compaction: { thresholdTokens: 100_000, keepTokens: 4_000 },
        ...overrides,
    });
    const workspace = join(root, 'workspace', PERSON.id);
    mkdirSync(workspace, { recursive: true });
    return { runtime, store, channel, files, root, workspace };
}

/** 客户端消息编号的计数器。 */
let messageSeq = 0;

/**
 * 模拟有人在网页渠道发一条消息，每次使用新的去重编号。
 *
 * @param runtime - 运行时。
 * @param text - 消息正文。
 * @returns 落库的事件。
 */
export function personSays(runtime: AgentRuntime, text: string) {
    messageSeq += 1;
    return runtime.receiveMessage({
        channel: 'web',
        text,
        clientMessageId: `m-${messageSeq}`,
    });
}

/** 收到的消息前的时间前缀，例如 `[2026/10/21周三 12:00] `。 */
const TIME_STAMP = /^\[[^\]]*\d{2}:\d{2}\] /;

/**
 * 取出一次请求里双方说的话：收到的消息去掉时间前缀，智能体用 `send` 发出的每条消息和直接
 * 写出的文字都算智能体说的；系统提示词、系统说明和工具结果不算。
 *
 * @param request - 模型收到的请求。
 * @returns 例如 `['user: 你好', 'assistant: 在']`。
 */
export function conversationOf(request: ModelRequest): string[] {
    const lines: string[] = [];
    for (const message of request.messages) {
        const text = contentText(message.content);
        if (message.role === 'user' && !text.startsWith('<system-reminder>')) {
            lines.push(`user: ${text.replace(TIME_STAMP, '')}`);
        }
        if (message.role !== 'assistant') {
            continue;
        }
        if (message.content) {
            lines.push(`assistant: ${message.content}`);
        }
        for (const call of message.toolCalls ?? []) {
            if (call.name === 'send') {
                const { messages } = JSON.parse(call.arguments) as { messages: string[] };
                lines.push(...messages.map((text) => `assistant: ${text}`));
            }
        }
    }
    return lines;
}
