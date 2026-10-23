/**
 * 内置工具：对外说话的 `send`，以及读写笔记的 `note_write`、`note_search`。
 */
import { z } from 'zod/v4';
import { localDate } from '../agent/context.js';
import type { CoreStore, OutboundDraft } from '../store/types.js';
import { defineTool, type AgentTool, type ToolContext } from './registry.js';

/** `send` 工具的名称。 */
export const SEND_TOOL = 'send';

/** 单条文字消息的最大字符数。 */
const MAX_MESSAGE_LENGTH = 4000;
/** 一次 `send` 最多带几条消息。 */
const MAX_MESSAGES = 15;
/** 一次 `send` 最多带几张图片和几个文件（合计）。 */
const MAX_ATTACHMENTS = 10;
/** 一次 `send` 附件的总字节数上限。 */
const MAX_ATTACHMENT_BYTES = 512 * 1024 * 1024;
/** HTML 卡片源码的最大字符数。 */
const MAX_HTML_LENGTH = 200_000;
/** 单条笔记的最大字符数。 */
const MAX_NOTE_LENGTH = 2000;

/** 文件引用的说明，图片和文件共用。 */
const FILE_REF = z
    .string()
    .trim()
    .min(1)
    .max(1000)
    .describe('文件编号（如 f_3a9c51d2），或者工作区里的路径');

/** `send` 的一条消息：文字，或者图片、文件、HTML 卡片。 */
const messageItem = z.union([
    z.string().trim().min(1).max(MAX_MESSAGE_LENGTH).describe('一条文字消息，可以写 Markdown'),
    z.discriminatedUnion('type', [
        z.object({
            type: z.literal('image'),
            file: FILE_REF,
            caption: z.string().trim().max(1000).optional().describe('图片说明，可省略'),
        }),
        z.object({
            type: z.literal('file'),
            file: FILE_REF,
            caption: z.string().trim().max(1000).optional().describe('文件说明，可省略'),
        }),
        z.object({
            type: z.literal('html'),
            title: z.string().trim().min(1).max(100).describe('卡片标题'),
            html: z
                .string()
                .trim()
                .min(1)
                .max(MAX_HTML_LENGTH)
                .describe('完整、自成一体的 HTML，样式和脚本写在里面，不能访问网络'),
        }),
    ]),
]);

/** `send` 的一条消息，校验后的类型。 */
type MessageItem = z.infer<typeof messageItem>;

/**
 * 把一组消息转成发送内容：先检查所有文件引用，全部合格才返回。
 *
 * @param messages - 模型给出的消息。
 * @param context - 用来解析文件引用。
 * @returns 每条消息对应的发送内容。
 * @throws 引用的文件不存在、图片项不是图片、附件太多或太大时抛出，一条都不发。
 */
async function prepareDrafts(
    messages: readonly MessageItem[],
    context: ToolContext,
): Promise<OutboundDraft[]> {
    const attachments = messages.filter(
        (item) => typeof item !== 'string' && item.type !== 'html',
    ).length;
    if (attachments > MAX_ATTACHMENTS) {
        throw new Error(`一次最多发 ${MAX_ATTACHMENTS} 张图片或文件，这次有 ${attachments} 个。`);
    }
    const drafts: OutboundDraft[] = [];
    let bytes = 0;
    for (const [index, item] of messages.entries()) {
        if (typeof item === 'string') {
            drafts.push({ kind: 'text', text: item });
            continue;
        }
        if (item.type === 'html') {
            drafts.push({ kind: 'html', text: item.html, title: item.title });
            continue;
        }
        let file;
        try {
            file = await context.files.resolve(item.file, context.workspace);
        } catch (error) {
            throw new Error(`第 ${index + 1} 条：${(error as Error).message}`);
        }
        if (item.type === 'image' && !file.mime.startsWith('image/')) {
            throw new Error(
                `第 ${index + 1} 条：${item.file} 是 ${file.mime}，不是图片，请改用 type: "file"。`,
            );
        }
        bytes += file.size;
        drafts.push({ kind: item.type, text: item.caption ?? '', fileId: file.id });
    }
    if (bytes > MAX_ATTACHMENT_BYTES) {
        throw new Error('这次的附件合计超过 512 MB。');
    }
    return drafts;
}

/**
 * `send`：向当前运行的渠道发出一组消息，这是智能体对外说话的唯一方式。模型写的其他文字
 * 对方看不到。
 *
 * 参数：
 * - `messages`：1 到 15 条消息，按顺序逐条发出。每条是文字（字符串，可以写 Markdown），或者
 *   图片、文件、HTML 卡片（带 `type` 的对象）。图片和文件合计最多 10 个、总共不超过 512 MB。
 * - `end_turn`：为 true 时发送后立即结束本轮，省下一次模型调用。必填：可选时模型在新对话里
 *   常常不设，多一次模型调用；必填后每次都要明确选择。
 *
 * 发送前先检查所有图片和文件：有一项不合格就一条也不发，把原因交回模型，避免出现文字发出去
 * 了、图片没发的半截回复。工作区里的文件发出时登记进文件库。
 *
 * 每发一条之前都检查运行是否已被停止；中途被停止或发送失败时，剩下的消息不再发出，结果里
 * 写明发出了几条和原因。一条都没发出就失败时，错误照常交给注册表。设计见
 * `docs/research/reply-protocol-2026-10-22.md` 和 `docs/research/multimodal-send-2026-10-23.md`。
 */
export const sendTool = defineTool({
    name: SEND_TOOL,
    description:
        '向当前对话发送消息。这是对外说话的唯一方式，你写的其他文字对方看不到。messages 里的每一项是一条消息，按顺序发出：文字直接写字符串，可以用 Markdown 和代码块；图片、文件和 HTML 卡片写成带 type 的对象，图片和文件用文件编号或工作区路径引用。说完且本轮没有别的事时，设置 end_turn。',
    parameters: z.object({
        messages: z
            .array(messageItem)
            .min(1)
            .max(MAX_MESSAGES)
            .describe('要发送的消息，每一项是一条'),
        end_turn: z.boolean().describe('发送后结束本轮'),
    }),
    async execute({ messages, end_turn }, context) {
        const drafts = await prepareDrafts(messages, context);
        let sent = 0;
        let stopped: string | null = null;
        for (const draft of drafts) {
            if (context.signal.aborted) {
                stopped = '本轮被停止了';
                break;
            }
            try {
                await context.say(draft);
            } catch (error) {
                if (sent === 0) {
                    throw error;
                }
                stopped = (error instanceof Error ? error.message : String(error)).replace(
                    /。$/,
                    '',
                );
                break;
            }
            sent += 1;
        }
        if (stopped !== null) {
            const unsent = drafts.length - sent;
            return {
                content:
                    sent === 0
                        ? `没有发出：${stopped}。`
                        : `发出了前 ${sent} 条，后 ${unsent} 条没有发出：${stopped}。`,
            };
        }
        return { content: sentResult(sent), endTurn: end_turn };
    },
});

/**
 * `send` 全部发出后交回模型的结果。
 *
 * @param count - 发出的条数。
 * @returns 例如 `已发送 3 条。`。
 */
export function sentResult(count: number): string {
    return `已发送 ${count} 条。`;
}

/**
 * 创建笔记工具。
 *
 * - `note_write`：记下一条笔记，范围固定为 `shared`，并记录是哪次运行写下的。
 * - `note_search`：按关键词字面包含匹配查找笔记，默认返回 8 条，最多 20 条；每条前面标上
 *   智能体时区下的修改日期。
 *
 * @param store - 笔记所在的存储。
 * @param timezone - 智能体所在的 IANA 时区，用来确定笔记日期。
 * @returns `note_write` 和 `note_search` 两个工具。
 */
export function noteTools(store: CoreStore, timezone: string): AgentTool<any>[] {
    return [
        defineTool({
            name: 'note_write',
            description:
                '记下一条以后需要记住的事实、偏好、决定或待办。写成独立可读的一句话，不要记录闲聊。',
            parameters: z.object({
                text: z.string().trim().min(1).max(MAX_NOTE_LENGTH).describe('笔记内容'),
            }),
            execute({ text }, context) {
                store.writeNote(
                    { scope: 'shared', text, sourceRunId: context.run.id },
                    context.now(),
                );
                return { content: '已记下。' };
            },
        }),
        defineTool({
            name: 'note_search',
            description: '按关键词检索以前记下的笔记。',
            parameters: z.object({
                query: z.string().trim().min(1).max(200).describe('关键词，按原文包含匹配'),
                limit: z.number().int().min(1).max(20).optional().describe('最多返回条数，默认 8'),
            }),
            execute({ query, limit }) {
                const notes = store.searchNotes(query, limit ?? 8);
                if (notes.length === 0) {
                    return { content: '没有找到相关笔记。' };
                }
                return {
                    content: notes
                        .map((note) => `- [${localDate(note.updatedAt, timezone)}] ${note.text}`)
                        .join('\n'),
                };
            },
        }),
    ];
}
