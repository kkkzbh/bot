/**
 * 网页端访问 qqbot-core 接口的封装：请求函数、实时推送订阅、显示用的标签和格式化函数。
 *
 * 数据类型直接复用 core 的定义，前后端不会各写一份。
 */
import type {
    ActivityDetail,
    ActivityLink,
    ActivityRun,
    ActivityStatus,
    ActivitySummary,
    ActivityTaskTurn,
    TaskTurnLinks,
} from '../../../../core/activities.js';
import type { AgentLimits } from '../../../../core/agent/limits.js';
import type { ModelMessage } from '../../../../core/model.js';
import type {
    ConversationItem,
    DailyUsage,
    FileRecord,
    OutboundRecord,
    RecordedToolCall,
    RunContext,
    RunContextMessage,
    RunRecord,
    RunStepRecord,
    TaskDeliverable,
    TaskItemRecord,
    TaskRecord,
    TaskRunnerConfig,
    TaskTurnRecord,
} from '../../../../core/store/types.js';

export type {
    ActivityDetail,
    ActivityLink,
    ActivityRun,
    ActivityStatus,
    ActivitySummary,
    ActivityTaskTurn,
    ConversationItem,
    FileRecord,
    ModelMessage,
    OutboundRecord,
    RecordedToolCall,
    RunContext,
    RunContextMessage,
    RunRecord,
    RunStepRecord,
    TaskDeliverable,
    TaskItemRecord,
    TaskRecord,
    TaskRunnerConfig,
    TaskTurnRecord,
};

/** 一个任务的详情。 */
export interface TaskDetail {
    /** 任务。 */
    readonly task: TaskRecord;
    /** 每一轮，按序号排列，带上发起者和通知的处理者。 */
    readonly turns: (TaskTurnRecord & TaskTurnLinks)[];
    /** 最近的进展，从旧到新。 */
    readonly items: TaskItemRecord[];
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
 * - `task`：任务状态变化，或者有了新的进展。
 */
export type LiveUpdate =
    | { readonly type: 'event' | 'outbound'; readonly item: ConversationItem }
    | { readonly type: 'run'; readonly run: RunRecord }
    | { readonly type: 'task'; readonly task: TaskRecord; readonly item: TaskItemRecord | null };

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
    /** 发送一条消息，可以带已上传的附件；`clientMessageId` 用于去重，重试时应保持不变。 */
    send: (text: string, attachments: readonly string[], clientMessageId: string) =>
        post<unknown>('/messages', { text, attachments, clientMessageId }),
    /** 上传一个文件，返回文件库里的记录。 */
    upload: (file: File) =>
        request<{ file: FileRecord }>('/files', {
            method: 'POST',
            headers: {
                'content-type': file.type || 'application/octet-stream',
                'x-file-name': encodeURIComponent(file.name || 'file'),
            },
            body: file,
        }),
    /** 读取最近的任务。 */
    tasks: () => request<{ tasks: TaskRecord[] }>('/tasks?limit=100'),
    /** 读取一个任务的详情。 */
    task: (id: string) => request<TaskDetail>(`/tasks/${encodeURIComponent(id)}`),
    /** 停止任务当前的一轮。 */
    stopTask: (id: string) => post<{ stopped: boolean }>(`/tasks/${encodeURIComponent(id)}/stop`),
    /** 确认一条消息已经显示。 */
    ack: (outboundId: string) => post<unknown>(`/outbound/${encodeURIComponent(outboundId)}/ack`),
    /** 停止当前运行；`interrupted` 表示是否有运行被停止。 */
    interrupt: () => post<{ interrupted: boolean }>('/interrupt'),
    /** 读取一页活动，每页 50 条；`before` 是上一页最后一个活动的编号。 */
    activities: (before?: string) =>
        request<{ activities: ActivitySummary[] }>(
            `/activities?limit=50${before ? `&before=${encodeURIComponent(before)}` : ''}`,
        ),
    /** 读取一个活动的详情；编号也可以是活动里任意一次运行的编号。 */
    activity: (id: string) => request<ActivityDetail>(`/activities/${encodeURIComponent(id)}`),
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

/**
 * 文件库里一个文件的地址。
 *
 * @param id - 文件编号。
 * @param download - 是否作为附件下载。
 * @returns 地址。
 */
export function fileUrl(id: string, download = false): string {
    return `${API}/files/${encodeURIComponent(id)}${download ? '?download=1' : ''}`;
}

/**
 * 把字节数写成便于阅读的大小。
 *
 * @param bytes - 字节数。
 * @returns 例如 `512 B`、`34.2 KB`、`3.1 MB`。
 */
export function formatBytes(bytes: number): string {
    if (bytes < 1024) {
        return `${bytes} B`;
    }
    if (bytes < 1024 * 1024) {
        return `${(bytes / 1024).toFixed(1)} KB`;
    }
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** 任务状态的显示名称。 */
export const TASK_STATUS_LABELS: Record<TaskRecord['status'], string> = {
    running: '进行中',
    idle: '已完成',
    failed: '失败',
    stopped: '已停止',
    interrupted: '中断',
};

/** 执行者思考程度的显示名称；不在表里的直接显示原值。 */
export const EFFORT_LABELS: Record<string, string> = {
    none: '不思考',
    minimal: '最低',
    low: '低',
    medium: '中',
    high: '高',
    xhigh: '很高',
};

/** 执行者沙箱的显示名称；不在表里的直接显示原值。 */
export const SANDBOX_LABELS: Record<string, string> = {
    'danger-full-access': '不限制',
    'workspace-write': '只能写任务目录',
    'read-only': '只读',
};

/**
 * 执行者配置的一句话说明。
 *
 * @param config - 执行者配置。
 * @returns 例如 `gpt-6-luna · 思考程度高`。
 */
export function describeConfig(config: TaskRunnerConfig): string {
    return `${config.model} · 思考程度${EFFORT_LABELS[config.effort] ?? config.effort}`;
}

/** 任务一轮的状态的显示名称。 */
export const TURN_STATUS_LABELS: Record<TaskTurnRecord['status'], string> = {
    running: '进行中',
    completed: '完成',
    failed: '失败',
    interrupted: '中断',
};

/** 任务进展种类的显示名称。 */
export const TASK_ITEM_LABELS: Record<string, string> = {
    message: '说明',
    answer: '最终回答',
    command: '命令',
    file_change: '改动文件',
    search: '搜索',
    tool: '工具',
    plan: '计划',
    question: '提问',
    error: '错误',
};

/** 运行状态的显示名称。 */
export const RUN_STATUS_LABELS: Record<RunRecord['status'], string> = {
    running: '进行中',
    completed: '完成',
    failed: '失败',
    interrupted: '中断',
};

/** 活动状态的显示名称。 */
export const ACTIVITY_STATUS_LABELS: Record<ActivityStatus, string> = {
    ...RUN_STATUS_LABELS,
    waiting: '等待任务',
};

/**
 * 时长的显示文本。
 *
 * @param ms - 毫秒。
 * @returns 一分钟内显示秒（不到 10 秒保留一位小数），更长显示几分几秒，例如 `4.2 秒`、`2 分 30 秒`。
 */
export function formatDuration(ms: number): string {
    const seconds = ms / 1000;
    if (seconds < 10) {
        return `${seconds.toFixed(1)} 秒`;
    }
    if (seconds < 60) {
        return `${Math.round(seconds)} 秒`;
    }
    const whole = Math.round(seconds);
    return `${Math.floor(whole / 60)} 分 ${whole % 60} 秒`;
}

/**
 * 取出一段文字的第一行，用作标题。
 *
 * @param text - 文字；为 null 时返回空字符串。
 * @returns 第一行，去掉首尾空白。
 */
export function firstLine(text: string | null): string {
    return (text ?? '').split('\n')[0]!.trim();
}

/** 任务一轮结束时的说法。 */
const TURN_RESULT_LABELS: Record<TaskTurnRecord['status'], string> = {
    running: '进行中',
    completed: '完成',
    failed: '失败',
    interrupted: '中断',
};

/**
 * 任务一轮的一句话说明。
 *
 * @param turn - 一轮。
 * @returns `label` 例如 `第 1 轮完成`；`detail` 例如 `用时 2 分 30 秒 · 2 个文件`，进行中时为空字符串。
 */
export function describeTurn(turn: TaskTurnRecord): { label: string; detail: string } {
    const label = `第 ${turn.seq} 轮${TURN_RESULT_LABELS[turn.status]}`;
    if (turn.endedAt === null) {
        return { label, detail: '' };
    }
    const files = turn.deliverables.filter((item) => item.file).length;
    const parts = [`用时 ${formatDuration(turn.endedAt - turn.startedAt)}`];
    if (turn.status === 'completed') {
        parts.push(files > 0 ? `${files} 个文件` : '没有文件');
    }
    return { label, detail: parts.join(' · ') };
}

/**
 * 地址栏 hash 里打开某个活动的链接。
 *
 * @param id - 活动编号。
 * @returns 例如 `#activity/<编号>`。
 */
export function activityHref(id: string): string {
    return `#activity/${encodeURIComponent(id)}`;
}

/**
 * 地址栏 hash 里打开某个任务的链接。
 *
 * @param id - 任务编号。
 * @returns 例如 `#tasks/t_4f2a91`。
 */
export function taskHref(id: string): string {
    return `#tasks/${encodeURIComponent(id)}`;
}

/** 步骤种类的显示名称。 */
export const STEP_KIND_LABELS: Record<RunStepRecord['kind'], string> = {
    model: '模型',
    tool: '工具',
    steer: '插话',
    compact: '压缩',
};

/** 系统提示词分段的显示名称；不在表里的分段直接显示分段名。 */
export const PROMPT_SECTION_LABELS: Record<string, string> = {
    identity: '身份与说话风格',
    conduct: '做事方式',
    person: '正在说话的人',
    channel: '渠道',
    environment: '运行环境',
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
