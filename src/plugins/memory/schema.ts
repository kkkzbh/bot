import type { Context } from 'koishi';
import '../../types/memory.js';

export const TABLES = { message: 'memory_message' } as const;

export function ensureMemoryTables(ctx: Context): void {
  ctx.model.extend(TABLES.message, {
    id: 'unsigned', conversationKey: 'string', isDirect: 'boolean', platformMessageId: 'string',
    senderKey: 'string', senderName: 'string', fromBot: 'boolean', replyToUserKeys: 'json',
    at: 'double', text: 'text', media: 'json', sensitivity: 'string',
  }, {
    autoInc: true,
    unique: [['conversationKey', 'platformMessageId']],
    indexes: [['conversationKey', 'at'], ['senderKey', 'at'], ['at']],
  });
}
