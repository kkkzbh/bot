/**
 * V1a 的内置工具：对外说话的 `send`，以及读写笔记的 `note_write`、`note_search`。
 */
import { z } from 'zod/v4';
import { localDate } from '../agent/context.js';
import type { CoreStore } from '../store/types.js';
import { defineTool, type AgentTool } from './registry.js';

/** `send` 工具的名称。 */
export const SEND_TOOL = 'send';

/** 单条消息的最大字符数。 */
const MAX_MESSAGE_LENGTH = 4000;
/** 一次 `send` 最多带几条消息。 */
const MAX_MESSAGES = 5;
/** 单条笔记的最大字符数。 */
const MAX_NOTE_LENGTH = 2000;

/**
 * `send`：向当前运行的渠道发出一组消息，这是智能体对外说话的唯一方式。模型写的其他文字
 * 对方看不到。
 *
 * 参数：
 * - `messages`：1 到 5 条消息，按顺序逐条发出。
 * - `end_turn`：为 true 时发送后立即结束本轮，省下一次模型调用。必填：可选时模型在新对话里
 *   常常不设，多一次模型调用；必填后每次都要明确选择。
 *
 * 每发一条之前都检查运行是否已被停止；中途被停止或发送失败时，剩下的消息不再发出，结果里
 * 写明发出了几条和原因。一条都没发出就失败时，错误照常交给注册表。设计见 `docs/research/reply-protocol-2026-10-22.md`。
 */
export const sendTool = defineTool({
    name: SEND_TOOL,
    description:
        '向当前对话发送消息。这是对外说话的唯一方式，你写的其他文字对方看不到。messages 里的每一项是一条消息，按顺序发出。说完且本轮没有别的事时，设置 end_turn。',
    parameters: z.object({
        messages: z
            .array(z.string().trim().min(1).max(MAX_MESSAGE_LENGTH))
            .min(1)
            .max(MAX_MESSAGES)
            .describe('要发送的消息，每一项是一条'),
        end_turn: z.boolean().describe('发送后结束本轮'),
    }),
    async execute({ messages, end_turn }, context) {
        let sent = 0;
        let stopped: string | null = null;
        for (const text of messages) {
            if (context.signal.aborted) {
                stopped = '本轮被停止了';
                break;
            }
            try {
                await context.say(text);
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
            const unsent = messages.length - sent;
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
