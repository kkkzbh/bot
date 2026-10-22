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
/** 单条笔记的最大字符数。 */
const MAX_NOTE_LENGTH = 2000;

/**
 * `send`：向当前运行的渠道发出一条消息，这是智能体对外说话的唯一方式。
 *
 * 参数：
 * - `text`：消息正文。
 * - `end_turn`：为 true 时发送后立即结束本轮，省下一次模型调用。
 */
export const sendTool = defineTool({
    name: SEND_TOOL,
    description:
        '向当前对话发送一条消息。这是对外说话的唯一方式；不调用它，对方就看不到任何内容。说完且本轮没有其他事要做时，设置 end_turn。',
    parameters: z.object({
        text: z.string().trim().min(1).max(MAX_MESSAGE_LENGTH).describe('要发送的消息正文'),
        end_turn: z.boolean().optional().describe('发送后结束本轮'),
    }),
    async execute({ text, end_turn }, context) {
        await context.say(text);
        return { content: '已发送。', endTurn: end_turn === true };
    },
});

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
