import type { Context } from 'koishi';
import '../../types/group-summary.js';

export const TABLES = { message: 'group_summary_message', result: 'group_summary_result' } as const;

export function ensureGroupSummaryTables(ctx: Context): void {
  ctx.model.extend(TABLES.message, {
    id: 'unsigned', groupId: 'string', platform: 'string', botSelfId: 'string', platformMessageId: 'string',
    senderId: 'string', senderName: 'string', capturedAt: 'double', text: 'text', media: 'json',
  }, { autoInc: true, unique: [['platform', 'botSelfId', 'groupId', 'platformMessageId']], indexes: [['groupId', 'id']] });
  ctx.model.extend(TABLES.result, {
    scopeId: 'string', groupId: 'string', platform: 'string', botSelfId: 'string',
    summary: 'text', messageCount: 'unsigned', startAt: 'double', endAt: 'double', updatedAt: 'double',
    lastError: { type: 'json', nullable: true },
  }, { primary: 'scopeId' });
}
