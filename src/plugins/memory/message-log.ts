import type { Context, Session } from 'koishi';
import { resolveReplyQueueKey } from '../../shared/outbound/index.js';
import { createKeyedStrandRunner } from '../../shared/outbound/strand.js';
import { readSessionMessageContent, resolveSessionDisplayName } from '../../shared/session/index.js';
import type { MemoryConfig, MemoryMessage, ReplyDeliveredEvent } from '../../types/memory.js';
import { TABLES } from './schema.js';

const DAY_MS = 24 * 60 * 60 * 1000;

type NewMessage = Omit<MemoryMessage, 'id' | 'segmentId'>;

/** L1: every message of the conversations the bot is in, with delivered bot replies attributed to their askers. */
export class MemoryMessageLog {
  private readonly storage = createKeyedStrandRunner();

  constructor(
    private readonly database: Context['database'],
    private readonly config: Pick<MemoryConfig, 'retentionDays'>,
    private readonly now: () => number = Date.now,
    /** Runs after a new message is stored, inside the conversation's serialized section. */
    private readonly onStored?: (message: MemoryMessage) => Promise<void>,
  ) {}

  async captureIncoming(session: Session): Promise<boolean> {
    if (session.platform !== 'onebot') return false;
    const conversationKey = resolveReplyQueueKey(session);
    const userId = session.userId;
    const platformMessageId = session.messageId;
    if (!conversationKey || !userId || !platformMessageId || userId === session.bot.selfId) return false;
    const { text, media } = readSessionMessageContent(session);
    if (!text && !media.length) return false;
    return this.store({
      conversationKey, isDirect: !!session.isDirect, platformMessageId,
      senderKey: `${session.platform}:${userId}`, senderName: resolveSessionDisplayName(session),
      fromBot: false, replyToUserKeys: [], at: this.now(), text, media,
      sensitivity: session.isDirect ? 'private' : 'open',
    });
  }

  async captureReply(event: ReplyDeliveredEvent): Promise<boolean> {
    const text = event.text.trim();
    const [platform, selfId, scope] = event.conversationKey.split(':');
    if (!text || !platform || !selfId || !scope) return false;
    const isDirect = scope === 'private';
    return this.store({
      conversationKey: event.conversationKey, isDirect, platformMessageId: `reply:${event.runId}`,
      senderKey: `${platform}:${selfId}`, senderName: 'bot', fromBot: true,
      replyToUserKeys: [...new Set(event.speakerIds)].map(id => `${platform}:${id}`),
      at: event.deliveredAt, text, media: [], sensitivity: isDirect ? 'private' : 'open',
    });
  }

  /** Removes raw messages older than the retention window; returns how many were removed. */
  async purgeExpired(): Promise<number> {
    const result = await this.database.remove(TABLES.message, { at: { $lt: this.now() - this.config.retentionDays * DAY_MS } });
    return result.removed ?? 0;
  }

  private store(message: NewMessage): Promise<boolean> {
    return this.storage.run(message.conversationKey, async () => {
      const existing = await this.database.get(TABLES.message, {
        conversationKey: message.conversationKey, platformMessageId: message.platformMessageId,
      }, ['id']);
      if (existing.length) return false;
      const stored = await this.database.create(TABLES.message, { ...message, segmentId: null });
      await this.onStored?.(stored);
      return true;
    });
  }
}
