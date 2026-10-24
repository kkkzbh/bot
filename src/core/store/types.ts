/**
 * 外循环持久化层的数据结构与存储接口。
 *
 * 本文件只定义"名词"：事件、运行、运行步骤、发送记录、笔记和用量。所有时间字段都是
 * Unix 毫秒时间戳；所有 `id` 都是随机 UUID。具体存储由宿主实现（见 `src/host/sqlite-store.ts`）。
 */
import type { ModelMessage, ModelToolSpec } from '../model.js';

/**
 * 入站事件的来源。信任判断只看来源，绝不看文本内容。
 *
 * - `person`：渠道上和它说话的人发来的消息。
 * - `system`：外循环自己产生的事件，例如"本轮未完成"的提示。
 * - `task`：派出去的任务的通知：一轮完成、失败、中断，或者有问题要问。它像收到的消息一样
 *   唤醒一次运行，但交给模型时用系统说明包起来，不算对方说的话。
 */
export type EventSource = 'person' | 'system' | 'task';

/**
 * 文件进入文件库的途径。
 *
 * - `upload`：对方在渠道上发来的。
 * - `workspace`：智能体从工作区发出或查看的。
 * - `task`：派出去的任务交付的。
 */
export type FileSource = 'upload' | 'workspace' | 'task';

/**
 * 文件库里的一个文件。内容按 SHA-256 存放，相同内容只存一份；同一份内容可以有多条记录，
 * 各自带名字。对话记录、发送记录和任务交付都只引用文件编号。
 */
export interface FileRecord {
    /** 文件编号，形如 `f_3a9c51d2`，模型用它引用文件。 */
    readonly id: string;
    /** 内容的 SHA-256 十六进制哈希。 */
    readonly sha256: string;
    /** 文件名，不含目录。 */
    readonly name: string;
    /** 按文件头判断的类型，例如 `image/png`；判断不出时按扩展名，再不行是 `application/octet-stream`。 */
    readonly mime: string;
    /** 字节数。 */
    readonly size: number;
    /** 进入文件库的途径。 */
    readonly source: FileSource;
    /** 登记时间。 */
    readonly createdAt: number;
}

/** 登记一个文件时需要提供的字段；编号由存储分配。 */
export type NewFile = Omit<FileRecord, 'id' | 'createdAt'>;

/**
 * 入站事件的种类。
 *
 * - `message`：会作为对话内容交给模型。
 * - `notice`：只显示在对话页上，不进入模型上下文。
 * - `interrupt`：对方停止了一次运行。既显示在对话页上，也作为一条说明交给后续运行的模型。
 */
export type EventKind = 'message' | 'notice' | 'interrupt';

/** 一条已经落库的入站事件。 */
export interface CoreEventRecord {
    /** 事件编号。 */
    readonly id: string;
    /** 受理时间。 */
    readonly ts: number;
    /** 事件来源，决定信任级别。 */
    readonly source: EventSource;
    /** 事件所属渠道，例如 `web`。 */
    readonly channel: string;
    /** 事件种类，决定是否进入模型上下文。 */
    readonly kind: EventKind;
    /** 事件正文。 */
    readonly text: string;
    /** 消息带的附件，按发来的顺序排列；没有附件时为空数组。 */
    readonly attachments: readonly FileRecord[];
    /** 去重键；同一个键只会受理一次。没有去重需求时为 null。 */
    readonly dedupeKey: string | null;
    /**
     * 读取这条消息的运行编号。收到的消息和任务通知在被某次运行交给模型之前为 null，即
     * "未读"；其他事件始终为 null。
     */
    readonly claimedRunId: string | null;
    /** 收到的消息被交给模型的时间；未读时为 null。其他事件为受理时间。 */
    readonly claimedAt: number | null;
    /** 任务通知对应的任务和轮次；其他事件为 null。 */
    readonly task: TaskTurnRef | null;
}

/** 指向任务的某一轮。 */
export interface TaskTurnRef {
    /** 任务编号。 */
    readonly taskId: string;
    /** 第几轮。 */
    readonly turn: number;
}

/** 写入一条新事件时需要提供的字段。 */
export interface NewEvent {
    /** 事件来源。 */
    readonly source: EventSource;
    /** 事件所属渠道。 */
    readonly channel: string;
    /** 事件种类。 */
    readonly kind: EventKind;
    /** 事件正文。 */
    readonly text: string;
    /** 附件的文件编号，文件必须已经在文件库里；省略表示没有附件。 */
    readonly attachments?: readonly string[];
    /** 去重键；省略或为 null 表示不去重。 */
    readonly dedupeKey?: string | null;
    /** 任务通知对应的任务和轮次；省略表示不是任务通知。 */
    readonly task?: TaskTurnRef | null;
}

/**
 * 运行所在的车道。
 *
 * - `user`：响应收到的消息的前台运行，允许兜底发送。
 * - `background`：后台运行，V1b 才会用到。
 */
export type RunLane = 'user' | 'background';

/**
 * 运行状态。
 *
 * - `running`：进行中。
 * - `completed`：正常结束。
 * - `failed`：因模型错误、预算或步数上限而失败。
 * - `interrupted`：被对方停止或因服务停止而中断，`error` 说明是哪一种。
 */
export type RunStatus = 'running' | 'completed' | 'failed' | 'interrupted';

/** 一次失败的详细原因，已经脱敏，足以区分不同的失败。 */
export interface RunError {
    /** 稳定的错误代码，例如 `model_failed`、`daily_token_limit`。 */
    readonly code: string;
    /** 给人看的错误说明。 */
    readonly message: string;
    /** 失败发生的阶段，例如模型调用的 `request`、`http`、`parse`。 */
    readonly stage?: string;
    /** 上游返回的 HTTP 状态码。 */
    readonly status?: number;
    /** 上游提供方返回的错误码。 */
    readonly providerCode?: string;
}

/**
 * 一次运行：从触发它的事件开始，到模型与工具循环结束为止。
 *
 * 运行归属于一个活动：一件事从对方开口到办完，可能包括派出任务、任务完成后被唤醒检查
 * 交付物等好几次运行。对方发来消息开始的运行自成一个活动，活动编号就是它自己的编号；只因
 * 任务通知唤醒的运行，归到发起那一轮任务的运行所在的活动。
 */
export interface RunRecord {
    /** 运行编号。 */
    readonly id: string;
    /** 所属活动的编号，即这个活动第一次运行的编号。 */
    readonly activityId: string;
    /** 所在车道。 */
    readonly lane: RunLane;
    /** 运行所属渠道，发出的消息也回到这个渠道。 */
    readonly channel: string;
    /** 触发本次运行的事件编号。 */
    readonly triggerEventId: string;
    /** 当前状态。 */
    readonly status: RunStatus;
    /** 开始时间。 */
    readonly startedAt: number;
    /** 结束时间；进行中时为 null。 */
    readonly endedAt: number | null;
    /** 本次运行使用的模型名。 */
    readonly model: string;
    /** 本次运行累计的输入 tokens。 */
    readonly tokensIn: number;
    /** 本次运行累计的输出 tokens。 */
    readonly tokensOut: number;
    /**
     * 模型最后写下、没有经过 `send` 的文字。对方看不到，只用于排查。
     */
    readonly finalText: string | null;
    /** 系统提示词各分段的摘要哈希，用来看出每次运行的提示词是否变化。 */
    readonly contextDigest: string | null;
    /** 失败原因；没有失败时为 null。 */
    readonly error: RunError | null;
}

/** 创建一次运行时需要提供的字段。 */
export interface NewRun {
    /** 所在车道。 */
    readonly lane: RunLane;
    /** 运行所属渠道。 */
    readonly channel: string;
    /** 触发本次运行的事件编号。 */
    readonly triggerEventId: string;
    /** 使用的模型名。 */
    readonly model: string;
    /** 系统提示词摘要，见 {@link RunRecord.contextDigest}。 */
    readonly contextDigest: string | null;
    /** 归属的活动，见 {@link RunRecord.activityId}；省略或为 null 时自成一个活动。 */
    readonly activityId?: string | null;
}

/** 结束一次运行时写入的结果。 */
export interface RunFinish {
    /** 最终状态，不能是 `running`。 */
    readonly status: Exclude<RunStatus, 'running'>;
    /** 没有发出去的文本，见 {@link RunRecord.finalText}。 */
    readonly finalText?: string | null;
    /** 失败原因。 */
    readonly error?: RunError | null;
}

/**
 * 运行步骤的种类。
 *
 * - `model`：一次模型调用。
 * - `tool`：一次工具执行。
 * - `steer`：运行期间对方发来的新消息，在一批工具执行完后插进本轮。
 * - `compact`：运行开始前，对话记录超过压缩阈值，开始了新的段落。
 */
export type RunStepKind = 'model' | 'tool' | 'steer' | 'compact';

/** 运行中的一个步骤，用于在活动页回看这次运行做了什么。 */
export interface RunStepRecord {
    /** 所属运行编号。 */
    readonly runId: string;
    /** 在运行内的序号，从 1 开始。 */
    readonly seq: number;
    /** 步骤种类。 */
    readonly kind: RunStepKind;
    /** 模型步骤是模型名，工具步骤是工具名，补发和插话步骤为 null。 */
    readonly name: string | null;
    /** 开始时间。 */
    readonly startedAt: number;
    /** 耗时（毫秒）。 */
    readonly durationMs: number;
    /** 本步骤的输入 tokens；只有模型步骤非零。 */
    readonly tokensIn: number;
    /** 本步骤的输出 tokens；只有模型步骤非零。 */
    readonly tokensOut: number;
    /** 一行摘要，在没有详情时显示。 */
    readonly summary: string;
    /** 本步骤实际看到和产出的内容；模型调用失败时为 null。 */
    readonly detail: RunStepDetail | null;
    /** 失败原因；没有失败时为 null。 */
    readonly error: RunError | null;
}

/** 模型请求的一次工具调用。 */
export interface RecordedToolCall {
    /** 工具名。 */
    readonly name: string;
    /** 解析后的 JSON 参数；模型给出的参数不是合法 JSON 时保留原始文本。 */
    readonly arguments: unknown;
}

/** 运行步骤的详情，按步骤种类区分。 */
export type RunStepDetail =
    | {
          /** 模型步骤。 */
          readonly kind: 'model';
          /** 模型输出的文本；没有文本时为 null。 */
          readonly text: string | null;
          /** 模型请求的工具调用，按模型给出的顺序排列。 */
          readonly toolCalls: readonly RecordedToolCall[];
          /** 模型结束这次输出的原因，例如 `stop`、`tool_calls`、`length`。 */
          readonly finishReason: string | null;
          /** 命中提供方提示词缓存的输入 tokens；提供方不报告时为 null。 */
          readonly cachedInputTokens: number | null;
          /**
           * 这次调用交给模型的消息条数，含系统提示词。输入就是系统提示词加上所用段落的前
           * 这么多减一条对话记录，见 {@link RunPrompt}。
           */
          readonly inputMessages: number;
      }
    | {
          /** 工具步骤。 */
          readonly kind: 'tool';
          /** 交回给模型的工具结果。 */
          readonly result: string;
      }
    | {
          /** 插话步骤。 */
          readonly kind: 'steer';
          /** 插入的消息正文，按到达顺序排列。 */
          readonly messages: readonly string[];
      }
    | {
          /** 压缩步骤。 */
          readonly kind: 'compact';
          /** 模型写的摘要；摘要失败、直接丢弃较早记录时为 null。 */
          readonly summary: string | null;
          /** 压缩前段落的估算 tokens。 */
          readonly tokensBefore: number;
          /** 原样保留到新段落的记录条数。 */
          readonly kept: number;
          /** 没有保留的记录条数，由摘要概括或直接丢弃。 */
          readonly dropped: number;
      };

/** 追加运行步骤时需要提供的字段；序号由存储分配。 */
export type NewRunStep = Omit<RunStepRecord, 'seq'>;

/** 系统提示词中的一个分段。 */
export interface PromptSection {
    /** 分段名，用于生成摘要和排查。 */
    readonly name: string;
    /** 分段正文。 */
    readonly text: string;
}

/**
 * 对话记录段落的开始原因。
 *
 * - `start`：这段对话的第一个段落。
 * - `compaction`：上一段超过压缩阈值，由模型写了摘要。
 * - `truncation`：上一段超过压缩阈值，摘要失败，直接丢弃了较早的记录。
 */
export type SegmentReason = 'start' | 'compaction' | 'truncation';

/**
 * 对话记录的一个段落。
 *
 * 对话记录是每段对话一份、只追加的模型上下文：系统提示词之后交给模型的每条消息都按顺序
 * 原样保存，包括工具调用和工具结果。交给模型的历史就是当前段落的全部记录，所以同一段落
 * 内，下一次请求总是以上一次请求开头，提示词缓存可以一直命中。只有压缩时开始新段落。
 */
export interface TranscriptSegment {
    /** 段落编号。 */
    readonly id: string;
    /** 所属对话，目前就是渠道名。 */
    readonly conversation: string;
    /** 在这段对话里是第几个段落，从 1 开始。 */
    readonly seq: number;
    /** 开始原因。 */
    readonly reason: SegmentReason;
    /** 开始时间。 */
    readonly startedAt: number;
}

/** 对话记录中的一条：交给模型的一条消息，保存渲染后的最终内容，之后不再修改。 */
export interface TranscriptEntry {
    /** 所属段落编号。 */
    readonly segmentId: string;
    /** 在段落内的序号，从 1 开始。 */
    readonly seq: number;
    /** 写下这条记录的运行；运行之外写入的（例如修补中断的工具调用）为 null。 */
    readonly runId: string | null;
    /** 写入时间。 */
    readonly createdAt: number;
    /** 交给模型的消息。 */
    readonly message: ModelMessage;
}

/**
 * 一次运行开始时加载的上下文。系统提示词分段和工具说明大多每次相同，存储按内容只保存
 * 一份；历史就是所在段落的对话记录。
 */
export interface NewRunPrompt {
    /** 系统提示词分段，按顺序拼接成系统消息。 */
    readonly sections: readonly PromptSection[];
    /** 交给模型的工具说明。 */
    readonly tools: readonly ModelToolSpec[];
    /** 这次运行使用的对话记录段落。 */
    readonly segmentId: string;
}

/** 读取出来的运行上下文，字段同 {@link NewRunPrompt}。 */
export type RunPrompt = NewRunPrompt;

/** 展开后的运行上下文中的一条消息。 */
export interface RunContextMessage {
    /** `history`：此前的对话记录；`run`：这次运行写进对话记录的消息。 */
    readonly origin: 'history' | 'run';
    /** 交给模型的消息。 */
    readonly message: ModelMessage;
}

/**
 * 展开后的运行上下文，供活动页查看。交给模型的消息依次是：系统提示词（各分段用空行
 * 拼接）、`messages`。
 */
export interface RunContext {
    /** 系统提示词分段。 */
    readonly sections: readonly PromptSection[];
    /** 交给模型的工具说明。 */
    readonly tools: readonly ModelToolSpec[];
    /** 系统提示词之后的消息，按交给模型的顺序排列。 */
    readonly messages: readonly RunContextMessage[];
}

/**
 * 发送记录的状态。
 *
 * - `intent`：已经决定发出，还没确认送达。
 * - `delivered`：渠道已经确认送达。
 */
export type OutboundStatus = 'intent' | 'delivered';

/**
 * 发出的消息的种类。
 *
 * - `text`：文字，可以是 Markdown，包括代码块。
 * - `image`：一张图片，`text` 是可选的说明。
 * - `file`：一个文件，`text` 是可选的说明。
 * - `html`：内嵌显示的 HTML 卡片，`text` 是 HTML 源码，`title` 是标题。
 */
export type OutboundKind = 'text' | 'image' | 'file' | 'html';

/** 要发出的一条消息的内容，见 {@link OutboundRecord}。 */
export interface OutboundDraft {
    /** 种类。 */
    readonly kind: OutboundKind;
    /** 正文：文字、图片或文件的说明、HTML 源码；图片和文件没有说明时为空字符串。 */
    readonly text: string;
    /** HTML 卡片的标题；其他种类为 null。 */
    readonly title?: string | null;
    /** 图片和文件在文件库里的编号；其他种类为 null。 */
    readonly fileId?: string | null;
}

/** 智能体发出的一条消息。 */
export interface OutboundRecord {
    /** 发送记录编号。 */
    readonly id: string;
    /** 发出这条消息的运行编号。 */
    readonly runId: string;
    /** 发往的渠道。 */
    readonly channel: string;
    /** 种类。 */
    readonly kind: OutboundKind;
    /** 正文，含义随种类不同，见 {@link OutboundDraft.text}。 */
    readonly text: string;
    /** HTML 卡片的标题；其他种类为 null。 */
    readonly title: string | null;
    /** 图片和文件；其他种类为 null。 */
    readonly file: FileRecord | null;
    /** 送达状态。 */
    readonly status: OutboundStatus;
    /** 决定发出的时间。 */
    readonly createdAt: number;
    /** 确认送达的时间；未送达时为 null。 */
    readonly deliveredAt: number | null;
}

/**
 * 派出去的任务的状态。
 *
 * - `running`：有一轮正在进行。
 * - `idle`：上一轮已经完成，可以追问或返工。
 * - `failed`：上一轮失败，仍可以追问重试。
 * - `stopped`：上一轮被停止。
 * - `interrupted`：服务重启，上一轮没有做完；追问时会恢复线程继续。
 */
export type TaskStatus = 'running' | 'idle' | 'failed' | 'stopped' | 'interrupted';

/** 派给执行者（目前是 Codex）的一个任务，可以有多轮。 */
export interface TaskRecord {
    /** 任务编号，形如 `t_4f2a91`。 */
    readonly id: string;
    /** 派出任务的对话，通知发回这里。 */
    readonly channel: string;
    /** 简短标题。 */
    readonly title: string;
    /** 第一轮的任务说明。 */
    readonly brief: string;
    /** 执行者，目前只有 `codex`。 */
    readonly runner: string;
    /** 最近一轮用的执行者配置；还没有一轮或这一轮没有记录时为 null。 */
    readonly config: TaskRunnerConfig | null;
    /** 执行者那边的线程编号；还没开始时为 null。 */
    readonly threadId: string | null;
    /** 当前状态。 */
    readonly status: TaskStatus;
    /** 任务目录的绝对路径，交付的成品在其中的 `outputs/`。 */
    readonly dir: string;
    /** 派出任务的运行编号。 */
    readonly createdByRunId: string;
    /** 创建时间。 */
    readonly createdAt: number;
    /** 最后变化的时间。 */
    readonly updatedAt: number;
}

/** 执行者做一轮任务时用的配置，每一轮开始时记下，两轮之间可能因为改了配置而不同。 */
export interface TaskRunnerConfig {
    /** 模型名。 */
    readonly model: string;
    /** 思考程度（推理强度），例如 `high`。 */
    readonly effort: string;
    /** 执行命令的沙箱，例如 `danger-full-access`。 */
    readonly sandbox: string;
}

/** 任务最终回答里的结构化报告，由 `outputSchema` 约束。 */
export interface TaskReport {
    /** 做了什么。 */
    readonly summary: string;
    /** `outputs/` 里的成品及用途。 */
    readonly deliverables: readonly { readonly path: string; readonly description: string }[];
    /** 自己做过的检查。 */
    readonly checks: readonly string[];
    /** 没做完、没核实或需要对方决定的事。 */
    readonly unresolved: readonly string[];
}

/** 宿主核实过的一个交付物。 */
export interface TaskDeliverable {
    /** 相对任务目录的路径。 */
    readonly path: string;
    /** 用途；报告里没有提到的文件为空字符串。 */
    readonly description: string;
    /** 登记进文件库的文件；文件有问题时为 null。 */
    readonly file: FileRecord | null;
    /** 问题，例如“报告里提到但文件不存在”“报告没有提到”；没有问题时为 null。 */
    readonly problem: string | null;
}

/**
 * 任务一轮的状态。
 *
 * - `running`：进行中。
 * - `completed`：完成。
 * - `failed`：执行者报告失败。
 * - `interrupted`：被停止或服务重启。
 */
export type TaskTurnStatus = 'running' | 'completed' | 'failed' | 'interrupted';

/** 任务的一轮：一次开始或追问，到执行者给出最终回答为止。 */
export interface TaskTurnRecord {
    /** 所属任务编号。 */
    readonly taskId: string;
    /** 第几轮，从 1 开始。 */
    readonly seq: number;
    /** 发起这一轮的运行编号：第一轮是派出任务的运行，之后是调用 `task_send` 的运行。 */
    readonly runId: string | null;
    /** 这一轮交给执行者的内容。 */
    readonly input: string;
    /** 这一轮用的执行者配置；记录配置之前的轮次为 null。 */
    readonly config: TaskRunnerConfig | null;
    /** 状态。 */
    readonly status: TaskTurnStatus;
    /** 开始时间。 */
    readonly startedAt: number;
    /** 结束时间；进行中时为 null。 */
    readonly endedAt: number | null;
    /** 执行者的最终回答原文；没有时为 null。 */
    readonly finalText: string | null;
    /** 解析出的结构化报告；回答不是合法报告时为 null。 */
    readonly report: TaskReport | null;
    /** 宿主核实过的交付物。 */
    readonly deliverables: readonly TaskDeliverable[];
    /** 失败或中断的原因；没有时为 null。 */
    readonly error: RunError | null;
    /** 这一轮的输入 tokens。 */
    readonly tokensIn: number;
    /** 这一轮的输出 tokens。 */
    readonly tokensOut: number;
}

/** 结束任务一轮时写入的结果。 */
export interface TaskTurnFinish {
    /** 最终状态，不能是 `running`。 */
    readonly status: Exclude<TaskTurnStatus, 'running'>;
    /** 最终回答原文。 */
    readonly finalText: string | null;
    /** 结构化报告。 */
    readonly report: TaskReport | null;
    /** 核实过的交付物。 */
    readonly deliverables: readonly TaskDeliverable[];
    /** 失败或中断的原因。 */
    readonly error: RunError | null;
    /** 输入 tokens。 */
    readonly tokensIn: number;
    /** 输出 tokens。 */
    readonly tokensOut: number;
}

/** 任务过程中的一条进展，供网页查看：执行者的说明、执行的命令、改动的文件等。 */
export interface TaskItemRecord {
    /** 所属任务编号。 */
    readonly taskId: string;
    /** 在任务内的序号，从 1 开始。 */
    readonly seq: number;
    /** 属于第几轮。 */
    readonly turnSeq: number;
    /** 发生时间。 */
    readonly at: number;
    /** 种类，例如 `message`、`command`、`file_change`、`search`、`error`。 */
    readonly kind: string;
    /** 显示的文字，已经截断。 */
    readonly text: string;
}

/** 追加一条任务进展时需要提供的字段；序号由存储分配。 */
export type NewTaskItem = Omit<TaskItemRecord, 'seq'>;

/** 智能体记下的一条笔记。 */
export interface NoteRecord {
    /** 笔记编号。 */
    readonly id: string;
    /**
     * 笔记范围。V1 只有一个人和它说话，笔记都是 `shared`；第二个人接入之前改为按人分开，
     * 见外循环 V1 实施计划的“后续阶段的前置要求”。
     */
    readonly scope: string;
    /** 笔记内容。 */
    readonly text: string;
    /** 写下这条笔记的运行编号；不是由运行写入时为 null。 */
    readonly sourceRunId: string | null;
    /** 创建时间。 */
    readonly createdAt: number;
    /** 最后修改时间。 */
    readonly updatedAt: number;
}

/**
 * 对话中的一项：对方或系统的事件，或智能体发出的消息。
 *
 * `ts` 是用于展示的时间；对话的先后顺序以存储给出的顺序为准。
 */
export type ConversationItem =
    | { readonly type: 'event'; readonly ts: number; readonly event: CoreEventRecord }
    | { readonly type: 'outbound'; readonly ts: number; readonly outbound: OutboundRecord };

/** 某一天的 token 用量。 */
export interface DailyUsage {
    /** 输入 tokens 合计。 */
    readonly tokensIn: number;
    /** 输出 tokens 合计。 */
    readonly tokensOut: number;
}

/**
 * 外循环的持久化存储。
 *
 * 每个状态变化都先写进存储再推送给界面；写入后立即可读。实现可以把写入攒成一批稍后提交
 * 到磁盘，所以"可读"不等于"已落盘"：需要确保落盘的时刻调用 {@link CoreStore.flush}。
 * 恢复时只读存储，不依赖进程内存。所有方法都是同步的，单个方法调用是原子的。
 */
export interface CoreStore {
    /**
     * 立即把此前的全部写入提交到磁盘。在发出消息之前、受理收到的消息之后和服务停止之前调用。
     *
     * @throws 提交失败时抛出，此时这一批写入全部撤销。
     */
    flush(): void;

    /**
     * 在一个事务里执行一组写入；嵌套调用会并入外层事务。
     *
     * @param fn - 要在事务内执行的函数。
     * @returns `fn` 的返回值。
     * @throws `fn` 抛出的错误；此时事务回滚。
     */
    transaction<T>(fn: () => T): T;

    /**
     * 写入一条事件。
     *
     * @param input - 事件内容。
     * @param at - 受理时间。
     * @returns `event` 是落库的事件；`created` 为 false 表示同一去重键已经受理过，返回的是旧事件。
     */
    appendEvent(
        input: NewEvent,
        at: number,
    ): { readonly event: CoreEventRecord; readonly created: boolean };

    /**
     * 按编号读取事件。
     *
     * @param id - 事件编号。
     * @returns 事件；不存在时为 null。
     */
    getEvent(id: string): CoreEventRecord | null;

    /**
     * 读取某个渠道最近的对话。
     *
     * @param channel - 渠道。
     * @param limit - 最多返回的条数。
     * @returns 最新的 `limit` 项，按到达顺序从旧到新排列。
     */
    listConversation(channel: string, limit: number): ConversationItem[];

    /**
     * 读取未读的消息。
     *
     * @param channel - 只读这个渠道；省略时读全部渠道。
     * @returns 未读消息，按到达顺序排列。
     */
    listUnclaimedMessages(channel?: string): CoreEventRecord[];

    /**
     * 把收到的消息标记为已被某次运行读取。已经读过的消息保持不变。
     *
     * @param ids - 事件编号。
     * @param runId - 读取它们的运行编号。
     * @param at - 读取时间。
     * @returns 这次新标记的消息，按到达顺序排列。
     */
    claimMessages(ids: readonly string[], runId: string, at: number): CoreEventRecord[];

    /**
     * 创建一次状态为 `running` 的运行。
     *
     * @param input - 运行信息。
     * @param at - 开始时间。
     * @returns 新建的运行。
     */
    createRun(input: NewRun, at: number): RunRecord;

    /**
     * 结束一次运行。
     *
     * @param id - 运行编号。
     * @param finish - 最终状态与结果。
     * @param at - 结束时间。
     * @returns 结束后的运行。
     * @throws 运行不存在或已经结束时抛出，保证每次运行只结束一次。
     */
    finishRun(id: string, finish: RunFinish, at: number): RunRecord;

    /**
     * 给运行累加 token 用量。
     *
     * @param id - 运行编号。
     * @param tokensIn - 新增的输入 tokens。
     * @param tokensOut - 新增的输出 tokens。
     */
    addRunUsage(id: string, tokensIn: number, tokensOut: number): void;

    /**
     * 按编号读取运行。
     *
     * @param id - 运行编号。
     * @returns 运行；不存在时为 null。
     */
    getRun(id: string): RunRecord | null;

    /**
     * 读取仍处于 `running` 状态的运行。服务启动时用来找出上次被意外中断的运行。
     *
     * @returns 这些运行，按开始先后排列。
     */
    listActiveRuns(): RunRecord[];

    /**
     * 分页读取活动，最近有运行的在前。每个活动用它的第一次运行表示。
     *
     * @param limit - 每页条数。
     * @param before - 上一页最后一个活动的编号；省略时从最新开始。
     * @returns 本页活动的第一次运行。
     */
    listActivities(limit: number, before?: string): RunRecord[];

    /**
     * 读取一个活动的全部运行。
     *
     * @param activityId - 活动编号。
     * @returns 按开始先后排列的运行。
     */
    listActivityRuns(activityId: string): RunRecord[];

    /**
     * 读取和一个活动有关的任务轮次：由活动里的运行发起的，以及通知由活动里的运行处理的。
     *
     * @param activityId - 活动编号。
     * @returns 按开始先后排列的轮次。
     */
    listActivityTaskTurns(activityId: string): TaskTurnRecord[];

    /**
     * 读取任务某一轮结束时写的通知。
     *
     * @param ref - 任务和轮次。
     * @returns 通知事件；还没有通知时为 null。
     */
    findTaskNotice(ref: TaskTurnRef): CoreEventRecord | null;

    /**
     * 分页读取运行，最新的在前。
     *
     * @param limit - 每页条数。
     * @param before - 上一页最后一次运行的编号；省略时从最新开始。
     * @returns 本页的运行。
     */
    listRuns(limit: number, before?: string): RunRecord[];

    /**
     * 追加一个运行步骤，序号自动递增。
     *
     * @param input - 步骤内容。
     * @returns 带序号的步骤。
     */
    appendRunStep(input: NewRunStep): RunStepRecord;

    /**
     * 读取一次运行的全部步骤。
     *
     * @param runId - 运行编号。
     * @returns 按序号排列的步骤。
     */
    listRunSteps(runId: string): RunStepRecord[];

    /**
     * 保存一次运行开始时加载的上下文。
     *
     * @param runId - 运行编号。
     * @param prompt - 系统提示词分段、工具说明和所用的对话记录段落。
     */
    saveRunPrompt(runId: string, prompt: NewRunPrompt): void;

    /**
     * 读取一次运行的上下文。
     *
     * @param runId - 运行编号。
     * @returns 运行上下文；运行没有保存上下文时为 null。
     */
    getRunPrompt(runId: string): RunPrompt | null;

    /**
     * 读取一段对话当前的对话记录段落。
     *
     * @param conversation - 对话，目前就是渠道名。
     * @returns 最新的段落；还没有对话记录时为 null。
     */
    currentSegment(conversation: string): TranscriptSegment | null;

    /**
     * 开始一个新的对话记录段落，之后的记录都写进它。
     *
     * @param input - `conversation` 是对话，`reason` 是开始原因。
     * @param at - 开始时间。
     * @returns 新段落。
     */
    startSegment(
        input: { readonly conversation: string; readonly reason: SegmentReason },
        at: number,
    ): TranscriptSegment;

    /**
     * 在段落末尾追加一条对话记录，序号自动递增。记录写入后不再修改。
     *
     * @param input - `segmentId` 是段落，`runId` 是写下它的运行，`message` 是交给模型的消息。
     * @param at - 写入时间。
     * @returns 新记录。
     */
    appendTranscript(
        input: {
            readonly segmentId: string;
            readonly runId: string | null;
            readonly message: ModelMessage;
        },
        at: number,
    ): TranscriptEntry;

    /**
     * 读取一个段落的全部对话记录。
     *
     * @param segmentId - 段落编号。
     * @returns 按序号排列的记录。
     */
    listTranscript(segmentId: string): TranscriptEntry[];

    /**
     * 记录一条待送达的消息，状态为 `intent`。
     *
     * @param input - `runId` 是发出它的运行，`channel` 是目标渠道，其余是消息内容；省略
     *   `kind` 时是文字。
     * @param at - 决定发出的时间。
     * @returns 新建的发送记录。
     */
    createOutbound(
        input: {
            readonly runId: string;
            readonly channel: string;
            readonly text: string;
        } & Partial<Omit<OutboundDraft, 'text'>>,
        at: number,
    ): OutboundRecord;

    /**
     * 登记一个文件。内容由文件库写到磁盘，这里只记元数据。
     *
     * @param input - 哈希、名字、类型、大小和来源。
     * @param at - 登记时间。
     * @returns 新建的文件记录。
     */
    saveFile(input: NewFile, at: number): FileRecord;

    /**
     * 按编号读取文件记录。
     *
     * @param id - 文件编号。
     * @returns 文件记录；不存在时为 null。
     */
    getFile(id: string): FileRecord | null;

    /**
     * 按内容和名字查找已经登记的文件。
     *
     * @param sha256 - 内容哈希。
     * @param name - 文件名。
     * @returns 最早登记的那条记录；没有时为 null。
     */
    findFile(sha256: string, name: string): FileRecord | null;

    /**
     * 创建一个任务，状态为 `running`。
     *
     * @param input - 对话、标题、说明、执行者、目录和派出它的运行。
     * @param at - 创建时间。
     * @returns 新建的任务。
     */
    createTask(
        input: Pick<
            TaskRecord,
            'channel' | 'title' | 'brief' | 'runner' | 'dir' | 'createdByRunId'
        >,
        at: number,
    ): TaskRecord;

    /**
     * 更新任务的状态、线程编号或目录。
     *
     * @param id - 任务编号。
     * @param patch - 要改的字段。
     * @param at - 更新时间。
     * @returns 更新后的任务。
     * @throws 任务不存在时抛出。
     */
    updateTask(
        id: string,
        patch: Partial<Pick<TaskRecord, 'status' | 'threadId' | 'dir'>>,
        at: number,
    ): TaskRecord;

    /**
     * 按编号读取任务。
     *
     * @param id - 任务编号。
     * @returns 任务；不存在时为 null。
     */
    getTask(id: string): TaskRecord | null;

    /**
     * 读取最近的任务，最近变化的在前。
     *
     * @param limit - 最多返回的条数。
     * @returns 任务。
     */
    listTasks(limit: number): TaskRecord[];

    /**
     * 开始任务的新一轮。
     *
     * @param input - `taskId` 是任务编号，`input` 是这一轮交给执行者的内容，`runId` 是发起它的运行，
     *   `config` 是执行者这一轮用的配置。
     * @param at - 开始时间。
     * @returns 新的一轮，序号自动递增。
     */
    startTaskTurn(
        input: {
            readonly taskId: string;
            readonly input: string;
            readonly runId: string | null;
            readonly config: TaskRunnerConfig | null;
        },
        at: number,
    ): TaskTurnRecord;

    /**
     * 结束任务的一轮。
     *
     * @param taskId - 任务编号。
     * @param seq - 第几轮。
     * @param finish - 结果。
     * @param at - 结束时间。
     * @returns 结束后的这一轮。
     * @throws 这一轮不存在或已经结束时抛出。
     */
    finishTaskTurn(taskId: string, seq: number, finish: TaskTurnFinish, at: number): TaskTurnRecord;

    /**
     * 读取任务的全部轮次。
     *
     * @param taskId - 任务编号。
     * @returns 按序号排列的轮次。
     */
    listTaskTurns(taskId: string): TaskTurnRecord[];

    /**
     * 追加一条任务进展，序号自动递增。
     *
     * @param input - 进展内容。
     * @returns 带序号的进展。
     */
    appendTaskItem(input: NewTaskItem): TaskItemRecord;

    /**
     * 读取任务最近的进展。
     *
     * @param taskId - 任务编号。
     * @param limit - 最多返回的条数。
     * @returns 最新的 `limit` 条，按序号从旧到新排列。
     */
    listTaskItems(taskId: string, limit: number): TaskItemRecord[];

    /**
     * 把一条消息标记为已送达；重复确认保留第一次的时间。
     *
     * @param id - 发送记录编号。
     * @param at - 送达时间。
     * @returns 更新后的发送记录；不存在时为 null。
     */
    markOutboundDelivered(id: string, at: number): OutboundRecord | null;

    /**
     * 写入一条笔记。
     *
     * @param input - `scope` 是笔记范围，`text` 是内容，`sourceRunId` 是写下它的运行。
     * @param at - 写入时间。
     * @returns 新建的笔记。
     */
    writeNote(
        input: {
            readonly scope: string;
            readonly text: string;
            readonly sourceRunId: string | null;
        },
        at: number,
    ): NoteRecord;

    /**
     * 按关键词查找笔记；关键词按字面包含匹配，`%`、`_` 不是通配符。
     *
     * @param query - 关键词。
     * @param limit - 最多返回的条数。
     * @returns 匹配的笔记，最近修改的在前。
     */
    searchNotes(query: string, limit: number): NoteRecord[];

    /**
     * 读取最近修改的笔记，用于放进系统提示词。
     *
     * @param limit - 最多返回的条数。
     * @returns 笔记，最近修改的在前。
     */
    listRecentNotes(limit: number): NoteRecord[];

    /**
     * 给某一天累加 token 用量。
     *
     * @param date - 智能体时区下的日期，格式 `YYYY-MM-DD`。
     * @param tokensIn - 新增的输入 tokens。
     * @param tokensOut - 新增的输出 tokens。
     */
    addDailyUsage(date: string, tokensIn: number, tokensOut: number): void;

    /**
     * 读取某一天的 token 用量。
     *
     * @param date - 智能体时区下的日期，格式 `YYYY-MM-DD`。
     * @returns 当天用量；没有记录时都为 0。
     */
    getDailyUsage(date: string): DailyUsage;
}
