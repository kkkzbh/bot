import type { Context } from 'koishi';
import '../../types/memory.js';

export const TABLES = {
  message: 'memory_message',
  segment: 'memory_segment',
  episode: 'memory_episode',
  episodeParticipant: 'memory_episode_participant',
  fact: 'memory_fact',
  profile: 'memory_profile',
  userSetting: 'memory_user_setting',
  maintenance: 'memory_maintenance',
} as const;

export function ensureMemoryTables(ctx: Context): void {
  ctx.model.extend(TABLES.message, {
    id: 'unsigned', conversationKey: 'string', isDirect: 'boolean', platformMessageId: 'string',
    senderKey: 'string', senderName: 'string', fromBot: 'boolean', replyToUserKeys: 'json',
    at: 'double', text: 'text', media: 'json', sensitivity: 'string',
    segmentId: { type: 'unsigned', nullable: true },
  }, {
    autoInc: true,
    unique: [['conversationKey', 'platformMessageId']],
    indexes: [['conversationKey', 'at'], ['senderKey', 'at'], ['at'], ['segmentId']],
  });
  ctx.model.extend(TABLES.segment, {
    runToken: { type: 'string', nullable: true },
    id: 'unsigned', conversationKey: 'string', status: 'string', trigger: { type: 'string', nullable: true },
    tokenCount: 'unsigned', messageCount: 'unsigned', firstAt: 'double', lastAt: 'double',
    closedAt: { type: 'double', nullable: true }, runAfter: { type: 'double', nullable: true },
    processedAt: { type: 'double', nullable: true }, attempts: 'unsigned',
    outcome: { type: 'json', nullable: true }, lastError: { type: 'json', nullable: true },
  }, { autoInc: true, indexes: [['conversationKey', 'status'], ['status', 'runAfter'], ['processedAt']] });
  ctx.model.extend(TABLES.episode, {
    id: 'unsigned', conversationKey: 'string', segmentId: 'unsigned', participants: 'json',
    startAt: 'double', endAt: 'double', summary: 'text', keyMessageIds: 'json', sensitivity: 'string',
    embedding: 'binary', embeddingModel: 'string', createdAt: 'double',
  }, { autoInc: true, indexes: [['conversationKey', 'endAt'], ['segmentId']] });
  ctx.model.extend(TABLES.episodeParticipant, {
    id: 'unsigned', episodeId: 'unsigned', userKey: 'string',
  }, { autoInc: true, unique: [['episodeId', 'userKey']], indexes: [['userKey']] });
  ctx.model.extend(TABLES.fact, {
    id: 'unsigned', userKey: 'string', content: 'text', category: 'string', importance: 'unsigned',
    sensitivity: 'string', origin: 'string', sourceConversationKey: 'string', sourceMessageIds: 'json',
    validFrom: 'double', invalidAt: { type: 'double', nullable: true }, invalidReason: { type: 'string', nullable: true },
    supersededBy: { type: 'unsigned', nullable: true }, embedding: 'binary', embeddingModel: 'string',
    recallCount: 'unsigned', lastRecalledAt: { type: 'double', nullable: true }, createdAt: 'double', updatedAt: 'double',
  }, { autoInc: true, indexes: [['userKey', 'invalidAt']] });
  ctx.model.extend(TABLES.profile, {
    revision: { type: 'string', initial: '' },
    relationship: { type: 'text', initial: '' },
    userKey: 'string', displayName: 'string', profile: 'text', dirty: 'boolean', updatedAt: 'double',
  }, { primary: 'userKey' });
  ctx.model.extend(TABLES.userSetting, {
    userKey: 'string', privateOpen: 'boolean', updatedAt: 'double',
  }, { primary: 'userKey' });
  ctx.model.extend(TABLES.maintenance, {
    key: 'string', lastRunAt: { type: 'double', nullable: true },
    lastResult: { type: 'json', nullable: true }, lastError: { type: 'json', nullable: true },
  }, { primary: 'key' });
}
