/**
 * 工具的定义方式与工具注册表。
 *
 * 工具用 zod 描述参数：同一份描述既转成 JSON Schema 交给模型，也用来校验模型给出的参数。
 */
import { z } from 'zod/v4';
import type { FileLibrary } from '../files.js';
import type { ContentPart, ModelToolCall, ModelToolSpec } from '../model.js';
import type { OutboundDraft, OutboundRecord, RunRecord } from '../store/types.js';

/** 工具执行时能用到的运行环境。 */
export interface ToolContext {
    /** 当前运行。 */
    readonly run: RunRecord;
    /** 当前运行的取消信号；运行被取代或服务停止时触发。 */
    readonly signal: AbortSignal;
    /** 取当前时间（毫秒），测试中可以替换。 */
    readonly now: () => number;
    /** 和当前这个人对话时的工作区目录，相对路径以它为起点。 */
    readonly workspace: string;
    /** 文件库。 */
    readonly files: FileLibrary;

    /**
     * 向当前运行的渠道发出一条消息。对外说话只能经过这里。
     *
     * @param draft - 消息内容。
     * @returns 新建的发送记录。
     * @throws 运行已经被取代或服务正在停止时抛出，过时的运行不能再说话。
     */
    say(draft: OutboundDraft): Promise<OutboundRecord>;
}

/** 工具结果里附带的一张图片。 */
export type ToolImage = Extract<ContentPart, { type: 'image' }>;

/** 工具执行的结果。 */
export interface ToolOutcome {
    /** 交回给模型的工具结果文本。 */
    readonly content: string;
    /** 附带交给模型看的图片，例如 `read` 读出的图片。 */
    readonly images?: readonly ToolImage[];
    /** 为 true 时，本次调用后直接结束运行，不再调用模型。 */
    readonly endTurn?: boolean;
}

/**
 * 一个可供模型调用的工具。
 *
 * @typeParam T - 校验通过后的参数类型。
 */
export interface AgentTool<T = unknown> {
    /** 工具名，在注册表内唯一。 */
    readonly name: string;
    /** 给模型看的说明：做什么、什么时候用。 */
    readonly description: string;
    /** 参数结构，同时用于生成 JSON Schema 和校验参数。 */
    readonly parameters: z.ZodType<T>;

    /**
     * 执行工具。
     *
     * @param args - 已经通过校验的参数。
     * @param context - 运行环境。
     * @returns 交回给模型的结果。
     * @throws 执行失败时抛出；注册表会把错误信息作为工具结果交回模型。
     */
    execute(args: T, context: ToolContext): Promise<ToolOutcome> | ToolOutcome;
}

/**
 * 定义一个工具。只做类型推断：让 `execute` 的参数类型由 `parameters` 自动推出。
 *
 * @param tool - 工具定义。
 * @returns 原样返回 `tool`。
 */
export function defineTool<T>(tool: AgentTool<T>): AgentTool<T> {
    return tool;
}

/** 注册表执行一次工具调用的结果。 */
export interface ToolInvocation {
    /** 交回给模型的内容；失败时是错误说明。 */
    readonly content: string;
    /** 附带交给模型看的图片；失败时为空数组。 */
    readonly images: readonly ToolImage[];
    /** 是否在本次调用后结束运行。 */
    readonly endTurn: boolean;
    /**
     * 失败信息；成功时为 null。失败时模型仍会收到 `content`，可以据此改正后重试。
     *
     * - `unknown_tool`：没有这个工具。
     * - `invalid_arguments`：参数不是合法 JSON 或不符合要求。
     * - `tool_failed`：工具执行时抛出了错误。
     */
    readonly error: {
        readonly code: 'unknown_tool' | 'invalid_arguments' | 'tool_failed';
        readonly message: string;
    } | null;
}

/** 管理一次运行可用的全部工具：生成给模型的工具说明，并执行模型请求的工具调用。 */
export class ToolRegistry {
    /** 按工具名索引的工具。 */
    private readonly tools = new Map<string, AgentTool>();

    /**
     * @param tools - 要注册的工具。
     * @throws 有两个工具同名时抛出。
     */
    constructor(tools: readonly AgentTool<any>[]) {
        for (const tool of tools) {
            if (this.tools.has(tool.name)) {
                throw new Error(`Tool ${tool.name} is registered twice.`);
            }
            this.tools.set(tool.name, tool as AgentTool);
        }
    }

    /**
     * 生成提供给模型的工具说明。
     *
     * @returns 每个工具的名称、说明和参数 JSON Schema（去掉了 `$schema` 字段）。
     */
    specs(): ModelToolSpec[] {
        return [...this.tools.values()].map((tool) => {
            const { $schema: _schema, ...parameters } = z.toJSONSchema(tool.parameters) as Record<
                string,
                unknown
            >;
            return { name: tool.name, description: tool.description, parameters };
        });
    }

    /**
     * 执行一次工具调用。所有失败都转成结果返回，不会抛出，这样模型能看到错误并自行改正。
     *
     * @param call - 模型请求的工具调用。
     * @param context - 运行环境。
     * @returns 执行结果；失败时 `error` 说明原因。
     */
    async invoke(call: ModelToolCall, context: ToolContext): Promise<ToolInvocation> {
        const tool = this.tools.get(call.name);
        if (!tool) {
            const message = `工具 ${call.name} 不存在。`;
            return {
                content: message,
                images: [],
                endTurn: false,
                error: { code: 'unknown_tool', message },
            };
        }
        let raw: unknown;
        try {
            raw = call.arguments.trim() ? JSON.parse(call.arguments) : {};
        } catch {
            const message = `工具 ${call.name} 的参数不是合法 JSON。`;
            return {
                content: message,
                images: [],
                endTurn: false,
                error: { code: 'invalid_arguments', message },
            };
        }
        const parsed = tool.parameters.safeParse(raw);
        if (!parsed.success) {
            const message = `工具 ${call.name} 的参数不符合要求：${z.prettifyError(parsed.error)}`;
            return {
                content: message,
                images: [],
                endTurn: false,
                error: { code: 'invalid_arguments', message },
            };
        }
        try {
            const outcome = await tool.execute(parsed.data, context);
            return {
                content: outcome.content,
                images: outcome.images ?? [],
                endTurn: outcome.endTurn === true,
                error: null,
            };
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            const message = `工具 ${call.name} 执行失败：${reason}`;
            return {
                content: message,
                images: [],
                endTurn: false,
                error: { code: 'tool_failed', message },
            };
        }
    }
}
