/**
 * 网页端访问 qqbot-core 接口的封装：请求函数、实时推送订阅、显示用的标签和格式化函数。
 *
 * 数据类型直接复用 core 的定义，前后端不会各写一份。
 */
import type { AgentLimits } from '../../../../core/agent/limits.js';
import type { ModelMessage } from '../../../../core/model.js';
import type {
    ConversationItem,
    DailyUsage,
    OutboundRecord,
    RecordedToolCall,
    RunContext,
    RunContextMessage,
    RunRecord,
    RunStepRecord,
} from '../../../../core/store/types.js';

export type {
    ConversationItem,
    ModelMessage,
    OutboundRecord,
    RecordedToolCall,
    RunContext,
    RunContextMessage,
    RunRecord,
    RunStepRecord,
};

/** 运行列表中的一项。 */
export interface RunSummary extends RunRecord {
    /** 触发这次运行的消息正文；事件不存在时为 null。 */
    readonly triggerText: string | null;
}

/** 一次运行的详情。 */
export interface RunDetail {
    /** 运行记录。 */
    readonly run: RunRecord;
    /** 按序号排列的步骤。 */
    readonly steps: RunStepRecord[];
    /** 运行加载的上下文；保存上下文之前的旧运行为 null。 */
    readonly context: RunContext | null;
    /** 触发这次运行的消息正文；事件不存在时为 null。 */
    readonly triggerText: string | null;
}

/** 服务状态，显示在页面顶栏。 */
export interface Status {
    /** 主智能体使用的模型名。 */
    readonly model: string;
    /** 今天的日期和 token 用量。 */
    readonly usageToday: DailyUsage & { readonly date: string };
    /** 步数与 token 上限。 */
    readonly limits: AgentLimits;
}

/**
 * SSE 推送的一条变化。
 *
 * - `event`、`outbound`：新的或更新的对话项，按键插入或替换。
 * - `run`：运行开始或结束。
 */
export type LiveUpdate =
    | { readonly type: 'event' | 'outbound'; readonly item: ConversationItem }
    | { readonly type: 'run'; readonly run: RunRecord };

/** 接口路径前缀。 */
const API = '/api/agent/v1';

/** 接口调用失败；消息可以直接显示在页面上。 */
export class ApiError extends Error {}

/**
 * 调用接口并解析 JSON 响应。
 *
 * @typeParam T - 响应体类型。
 * @param path - `/api/agent/v1` 之后的路径。
 * @param init - fetch 选项。
 * @returns 响应体。
 * @throws {@link ApiError} 连不上服务或返回非 2xx 时抛出，消息取自服务返回的错误说明。
 */
async function request<T>(path: string, init?: RequestInit): Promise<T> {
    let response: Response;
    try {
        response = await fetch(`${API}${path}`, init);
    } catch {
        throw new ApiError('无法连接服务');
    }
    const body = await response.json().catch(() => null);
    if (!response.ok) {
        throw new ApiError(body?.error?.message ?? `请求失败（HTTP ${response.status}）`);
    }
    return body as T;
}

/**
 * 以 JSON 请求体发送 POST 请求。
 *
 * @typeParam T - 响应体类型。
 * @param path - `/api/agent/v1` 之后的路径。
 * @param body - 请求体，省略时发送空对象。
 * @returns 响应体。
 * @throws {@link ApiError} 请求失败时抛出。
 */
function post<T>(path: string, body?: unknown): Promise<T> {
    return request<T>(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body ?? {}),
    });
}

/** 各接口的调用函数，失败时都抛出 {@link ApiError}。 */
export const api = {
    /** 读取服务状态。 */
    status: () => request<Status>('/status'),
    /** 读取最近的对话，默认 200 条。 */
    conversation: (limit = 200) =>
        request<{ items: ConversationItem[] }>(`/conversation?limit=${limit}`),
    /** 发送一条消息；`clientMessageId` 用于去重，重试时应保持不变。 */
    send: (text: string, clientMessageId: string) =>
        post<unknown>('/messages', { text, clientMessageId }),
    /** 确认一条消息已经显示。 */
    ack: (outboundId: string) => post<unknown>(`/outbound/${encodeURIComponent(outboundId)}/ack`),
    /** 停止当前运行；`interrupted` 表示是否有运行被停止。 */
    interrupt: () => post<{ interrupted: boolean }>('/interrupt'),
    /** 读取一页运行，每页 50 条；`before` 是上一页最后一次运行的编号。 */
    runs: (before?: string) =>
        request<{ runs: RunSummary[] }>(
            `/runs?limit=50${before ? `&before=${encodeURIComponent(before)}` : ''}`,
        ),
    /** 读取一次运行的详情。 */
    run: (id: string) => request<RunDetail>(`/runs/${encodeURIComponent(id)}`),
};

/**
 * 订阅实时推送。断线后浏览器会自动重连；每次连上都会通知调用方，以便重新拉取断线期间
 * 错过的数据。
 *
 * @param onUpdate - 收到一条变化时调用。
 * @param onConnected - 连上或重连成功时调用。
 * @param onDisconnected - 连接断开时调用。
 * @returns 取消订阅并关闭连接的函数。
 */
export function subscribe(
    onUpdate: (update: LiveUpdate) => void,
    onConnected: () => void,
    onDisconnected: () => void,
): () => void {
    const source = new EventSource(`${API}/stream`);
    source.addEventListener('open', onConnected);
    source.addEventListener('error', onDisconnected);
    source.addEventListener('update', (event) =>
        onUpdate(JSON.parse((event as MessageEvent<string>).data) as LiveUpdate),
    );
    return () => source.close();
}

/** 运行状态的显示名称。 */
export const RUN_STATUS_LABELS: Record<RunRecord['status'], string> = {
    running: '进行中',
    completed: '完成',
    superseded: '被新消息取代',
    failed: '失败',
    interrupted: '中断',
};

/** 步骤种类的显示名称。 */
export const STEP_KIND_LABELS: Record<RunStepRecord['kind'], string> = {
    model: '模型',
    tool: '工具',
    fallback_send: '补发回复',
    steer: '插话',
};

/** 系统提示词分段的显示名称；不在表里的分段直接显示分段名。 */
export const PROMPT_SECTION_LABELS: Record<string, string> = {
    identity: '身份与人设',
    person: '正在说话的人',
    channel: '渠道',
    tools: '工具规则',
    notes: '近期笔记',
    clock: '当前时间',
};

/**
 * 格式化时间：今天的只显示时分秒，其他日期加上月日。
 *
 * @param ms - Unix 毫秒时间戳。
 * @returns 例如 `22:08:02` 或 `10/20 22:08:02`。
 */
export function formatTime(ms: number): string {
    const date = new Date(ms);
    const today = new Date();
    const time = date.toLocaleTimeString('zh-CN', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
    });
    if (date.toDateString() === today.toDateString()) {
        return time;
    }
    return `${date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })} ${time}`;
}

/**
 * 简写 token 数。
 *
 * @param count - token 数。
 * @returns 一万以下原样显示；一万到一百万显示为 `k`；一百万以上显示为 `M`，例如 `12.6k`、`2M`。
 */
export function formatTokens(count: number): string {
    if (count >= 1_000_000) {
        return `${Number((count / 1_000_000).toFixed(1))}M`;
    }
    return count >= 10_000 ? `${Number((count / 1000).toFixed(1))}k` : String(count);
}
