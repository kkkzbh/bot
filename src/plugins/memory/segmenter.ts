import type { Context } from 'koishi';
import type { MemoryConfig, MemoryMessage, MemorySegment, MemorySegmentTrigger } from '../../types/memory.js';
import { TABLES } from './schema.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW_CACHE_MS = 10 * 60 * 1000;
const CJK = /[⺀-鿿가-힯豈-﫿＀-￯]/gu;

/** Rough model token count: one per CJK character, one per four other characters, plus framing. */
export function estimateMessageTokens(message: Pick<MemoryMessage, 'text' | 'media'>): number {
  const cjk = message.text.match(CJK)?.length ?? 0;
  return 4 + cjk + Math.ceil((message.text.length - cjk) / 4) + message.media.length * 8;
}

export function segmentWindowTokens(recentTokens: number, config: Pick<MemoryConfig, 'dailyBudget' | 'windowMinTokens' | 'windowMaxTokens'>): number {
  return Math.min(config.windowMaxTokens, Math.max(config.windowMinTokens, Math.ceil(recentTokens / config.dailyBudget)));
}

/** Local time of the next nightly run strictly after `now`. */
export function nextNightlyAt(now: number, hour: number): number {
  const next = new Date(now);
  next.setHours(hour, 0, 0, 0);
  if (next.getTime() <= now) next.setDate(next.getDate() + 1);
  return next.getTime();
}

function startOfLocalDay(now: number): number {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

/** Groups L1 messages of enabled conversations into segments and queues them for extraction. */
export class MemorySegmenter {
  private readonly windows = new Map<string, { tokens: number; at: number }>();

  constructor(
    private readonly database: Context['database'],
    private readonly config: MemoryConfig,
    private readonly now: () => number,
    private readonly onQueued: () => void,
  ) {}

  enabled(conversationKey: string): boolean {
    const [, , scope, id] = conversationKey.split(':');
    if (scope === 'private') return this.config.privateEnabled;
    return scope === 'group' && !!id && this.config.groupAllowlist.includes(id);
  }

  /** Adds a stored message to its conversation's open segment; the caller serializes per conversation. */
  async attach(message: MemoryMessage): Promise<void> {
    if (!this.enabled(message.conversationKey)) return;
    let [segment] = await this.database.get(TABLES.segment, { conversationKey: message.conversationKey, status: 'open' }, { limit: 1 });
    if (!segment) {
      segment = await this.database.create(TABLES.segment, {
        conversationKey: message.conversationKey, status: 'open', trigger: null, tokenCount: 0, messageCount: 0,
        firstAt: message.at, lastAt: message.at, closedAt: null, runAfter: null, processedAt: null,
        attempts: 0, outcome: null, lastError: null,
      });
    }
    const tokenCount = segment.tokenCount + estimateMessageTokens(message);
    await this.database.set(TABLES.message, { id: message.id }, { segmentId: segment.id });
    await this.database.set(TABLES.segment, { id: segment.id }, { tokenCount, messageCount: segment.messageCount + 1, lastAt: message.at });
    if (tokenCount >= this.config.windowMinTokens && tokenCount >= await this.windowTokens(message.conversationKey)) {
      await this.close({ ...segment, tokenCount }, 'window');
    }
  }

  /** Queues open segments whose oldest message nears L1 expiry; returns how many were queued. */
  async closeExpired(): Promise<number> {
    const segments = await this.database.get(TABLES.segment, {
      status: 'open', firstAt: { $lt: this.now() - this.config.expiryDays * DAY_MS },
    });
    for (const segment of segments) await this.close(segment, 'expiry');
    return segments.length;
  }

  async windowTokens(conversationKey: string): Promise<number> {
    const now = this.now();
    const cached = this.windows.get(conversationKey);
    if (cached && now - cached.at < WINDOW_CACHE_MS) return cached.tokens;
    const recent = await this.database.get(TABLES.message, { conversationKey, at: { $gte: now - DAY_MS } }, ['text', 'media']);
    const tokens = segmentWindowTokens(recent.reduce((total, message) => total + estimateMessageTokens(message), 0), this.config);
    this.windows.set(conversationKey, { tokens, at: now });
    return tokens;
  }

  private async close(segment: MemorySegment, trigger: MemorySegmentTrigger): Promise<void> {
    const now = this.now();
    let runAfter = now;
    if (trigger === 'window') {
      const closedToday = await this.database.get(TABLES.segment, {
        conversationKey: segment.conversationKey, trigger: 'window', closedAt: { $gte: startOfLocalDay(now) }, status: { $ne: 'skipped' },
      }, ['id']);
      if (closedToday.length >= this.config.dailyBudget) runAfter = nextNightlyAt(now, this.config.nightlyHour);
    }
    await this.database.set(TABLES.segment, { id: segment.id }, { status: 'queued', trigger, closedAt: now, runAfter });
    this.onQueued();
  }
}
