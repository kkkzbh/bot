/**
 * 对话记录里的消息：收到的消息、停止说明、笔记快照、压缩摘要，以及修补中断的工具调用、
 * 选出压缩时保留的记录。
 *
 * 这些消息在写进对话记录时渲染一次，之后原样交给模型，不再改写。依据见
 * `docs/research/context-assembly-2026-10-22.md`。
 */
import { contentImages, contentText, type ContentPart, type ModelMessage } from '../model.js';
import type { CoreEventRecord, NoteRecord } from '../store/types.js';
import { estimateTokens, formatLocalTime, localDate } from './context.js';

/**
 * 估算时一张图片按多少 token 计。实测长边 1568 像素的截图约 1000 个输入 token，见
 * `docs/research/multimodal-send-2026-10-23.md` 的“缩图实测”。
 */
const IMAGE_TOKENS = 1000;

/** 对方停止一次运行后，后续运行的模型在那个位置看到的说明。 */
export const INTERRUPT_MARKER = '[对方打断了你上一轮的回复。]';

/** 中断时还没有结果的工具调用，修补时补上的结果。 */
export const UNFINISHED_TOOL_RESULT = '没有执行完：服务中断了。';

/**
 * 压缩时追加在请求末尾的指令。只用于这次请求，不写进对话记录。
 */
export const COMPACTION_PROMPT = reminderText(
    [
        '对话记录太长了，请把到目前为止的对话写成一份摘要，之后会用它代替较早的记录。',
        '这次不要调用任何工具，直接输出摘要正文，不超过 800 字。摘要要写清：',
        '- 和对方聊过的主要话题和结论；',
        '- 对方提到的事实、偏好、约定和待办；',
        '- 你答应过、还没做完的事；',
        '- 最近正在聊什么。',
    ].join('\n'),
);

/**
 * 给消息加的时间前缀。
 *
 * @param ms - Unix 毫秒时间戳。
 * @param timezone - 智能体所在的 IANA 时区。
 * @returns 例如 `[2026/10/22周四 16:40]`。
 */
export function timeStamp(ms: number, timezone: string): string {
    return `[${formatLocalTime(ms, timezone)}]`;
}

/**
 * 收到的一条消息，前面加上收到的时间，模型据此知道现在几点、两条消息隔了多久。
 *
 * 带附件时，每个附件在正文后面占一行标签，写明文件编号、名字和大小，模型可以用编号引用它
 * （`read`、`send`、派任务）。图片同时作为图片部分交给模型。
 *
 * 任务通知（来源为 `task`）不是对方说的话，用系统说明包起来，时间写在说明里。
 *
 * @param event - 收到的消息，`ts` 是收到的时间。
 * @param timezone - 智能体所在的 IANA 时区。
 * @returns `user` 消息，例如 `[2026/10/22周四 16:40] 在吗`。
 */
export function receivedMessage(
    event: Pick<CoreEventRecord, 'ts' | 'text' | 'source' | 'attachments'>,
    timezone: string,
): ModelMessage {
    const stamp = timeStamp(event.ts, timezone);
    if (event.source === 'task') {
        return reminder(`${stamp} ${event.text}`);
    }
    const lines = [`${stamp} ${event.text}`.trimEnd()];
    const images: ContentPart[] = [];
    for (const file of event.attachments) {
        const image = file.mime.startsWith('image/');
        lines.push(
            `[${image ? '图片' : '文件'} ${file.id}，${file.name}，${formatBytes(file.size)}]`,
        );
        if (image) {
            images.push({ type: 'image', fileId: file.id, mime: file.mime });
        }
    }
    const text = lines.join('\n');
    if (images.length === 0) {
        return { role: 'user', content: text };
    }
    return { role: 'user', content: [{ type: 'text', text }, ...images] };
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

/**
 * 运行开始时进行中的任务。只在有任务时追加，让模型知道哪些活还在别处做着。
 *
 * @param lines - 每个任务一行，例如 `t_12「整理周报」：运行中，已用 3 分钟`。
 * @returns 一条系统说明。
 */
export function activeTasksMessage(lines: readonly string[]): ModelMessage {
    return reminder(`进行中的任务（完成、出错或有问题时会通知你）：\n${lines.join('\n')}`);
}

/**
 * 对方停止了一次运行。
 *
 * @param at - 停止的时间。
 * @param timezone - 智能体所在的 IANA 时区。
 * @returns 带时间前缀的停止说明。
 */
export function interruptMessage(at: number, timezone: string): ModelMessage {
    return { role: 'user', content: `${timeStamp(at, timezone)} ${INTERRUPT_MARKER}` };
}

/**
 * 每个段落开头的笔记快照。之后写下的笔记以 `note_write` 调用的形式留在记录里，更早的
 * 用 `note_search` 查。
 *
 * @param notes - 最近的笔记，最新的在前。
 * @param timezone - 智能体所在的 IANA 时区，用来确定笔记日期。
 * @returns 一条系统说明。
 */
export function notesSnapshot(notes: readonly NoteRecord[], timezone: string): ModelMessage {
    if (notes.length === 0) {
        return reminder('你还没有记下任何笔记。');
    }
    const lines = notes.map((note) => `- [${localDate(note.updatedAt, timezone)}] ${note.text}`);
    return reminder(
        `你记下的笔记（最近 ${notes.length} 条，更早的用 note_search 查）：\n${lines.join('\n')}`,
    );
}

/**
 * 压缩后新段落开头的摘要。
 *
 * @param summary - 模型写的摘要。
 * @returns 一条系统说明。
 */
export function summaryMessage(summary: string): ModelMessage {
    return reminder(`之前的对话已经压缩，下面是摘要，摘要之后是最近几轮的原文。\n\n${summary}`);
}

/**
 * 摘要失败、直接丢弃较早记录时，新段落开头的说明。
 *
 * @returns 一条系统说明。
 */
export function truncationMessage(): ModelMessage {
    return reminder('更早的对话已经省略。需要回忆以前的事时，先看笔记，没有再用 note_search。');
}

/**
 * 修补末尾没有结果的工具调用。服务在工具执行中途崩溃时会留下这种记录，提供方会拒绝缺少
 * 结果的工具调用，所以下一次运行前要补上。
 *
 * @param messages - 当前段落的消息。
 * @returns 需要追加的工具结果；没有缺失时为空数组。
 */
export function missingToolResults(messages: readonly ModelMessage[]): ModelMessage[] {
    let pending: string[] = [];
    for (const message of messages) {
        if (message.role === 'assistant') {
            pending = (message.toolCalls ?? []).map((call) => call.id);
        } else if (message.role === 'tool') {
            pending = pending.filter((id) => id !== message.toolCallId);
        } else {
            pending = [];
        }
    }
    return pending.map((id) => ({ role: 'tool', toolCallId: id, content: UNFINISHED_TOOL_RESULT }));
}

/**
 * 估算一条消息的 token 数，包括工具调用的名称和参数。
 *
 * @param message - 消息。
 * @returns 估算的 token 数。
 */
export function messageTokens(message: ModelMessage): number {
    let tokens = estimateTokens(contentText(message.content));
    if (message.role === 'user' || message.role === 'tool') {
        tokens += contentImages(message.content).length * IMAGE_TOKENS;
    }
    if (message.role === 'assistant') {
        for (const call of message.toolCalls ?? []) {
            tokens += estimateTokens(call.name) + estimateTokens(call.arguments);
        }
    }
    return tokens;
}

/**
 * 选出压缩时原样保留的最近几轮：从最新往回取，不超过 `keepTokens`，并且从一条收到的消息
 * 开始，不把一轮从中间切开。系统说明（旧段落的笔记快照、摘要）不算一轮的开始，新段落会
 * 重新生成它们。
 *
 * @param messages - 当前段落的消息。
 * @param keepTokens - 保留部分的估算 token 上限。
 * @returns 保留部分的起始下标；一轮也放不下时等于 `messages.length`。
 */
export function keepFrom(messages: readonly ModelMessage[], keepTokens: number): number {
    let used = 0;
    let start = messages.length;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
        used += messageTokens(messages[index]!);
        if (used > keepTokens) {
            break;
        }
        const message = messages[index]!;
        if (message.role === 'user' && !isReminder(message)) {
            start = index;
        }
    }
    return start;
}

/**
 * 判断一条消息是不是系统说明。
 *
 * @param message - 消息。
 * @returns 是用 `<system-reminder>` 包起来的 `user` 消息时为 true。
 */
export function isReminder(message: ModelMessage): boolean {
    return message.role === 'user' && contentText(message.content).startsWith('<system-reminder>');
}

/**
 * 系统说明：外循环告诉模型的信息，以 `user` 消息的形式追加，参考 Claude Code 的
 * `<system-reminder>`。
 *
 * @param text - 说明正文。
 * @returns `user` 消息。
 */
function reminder(text: string): ModelMessage {
    return { role: 'user', content: reminderText(text) };
}

/**
 * 系统说明的正文格式。
 *
 * @param text - 说明正文。
 * @returns 用 `<system-reminder>` 包起来的文本。
 */
function reminderText(text: string): string {
    return `<system-reminder>\n${text}\n</system-reminder>`;
}
