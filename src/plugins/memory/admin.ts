import { $, type Context } from 'koishi';
import type { MemoryAdminServiceLike, MemoryConsolidationResult, MemoryOverviewResponse } from '../../admin/contracts/memory.js';
import type { MemoryConfig } from '../../types/memory.js';
import { CONSOLIDATION_KEY, type MemoryConsolidator } from './consolidation.js';
import { invalidateProfile } from './state.js';
import { TABLES } from './schema.js';
import { nextNightlyAt, type MemorySegmenter } from './segmenter.js';
import type { MemoryStore } from './store.js';

const FAILED_LIMIT = 20;
const USER_LIMIT = 100;
const FACT_LIMIT = 300;
const EPISODE_LIMIT = 50;

function startOfLocalDay(now: number): number {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

/** Row counts per value of one field. */
async function countBy(database: Context['database'], table: string, field: string, query: Record<string, unknown> = {}): Promise<Map<string, number>> {
  const rows = await (database.select(table as never, query as never) as unknown as {
    groupBy(field: string, extra: Record<string, unknown>): { execute(): Promise<Array<Record<string, unknown>>> };
  }).groupBy(field, { count: (row: Record<string, unknown>) => $.count(row.id as never) }).execute();
  return new Map(rows.map((row) => [String(row[field]), Number(row.count)]));
}

/** Read and repair operations behind the admin memory page. */
export class MemoryAdminService implements MemoryAdminServiceLike {
  constructor(
    private readonly database: Context['database'],
    private readonly config: MemoryConfig,
    private readonly store: MemoryStore,
    private readonly segmenter: MemorySegmenter,
    private readonly consolidator: MemoryConsolidator,
    private readonly wakeWorker: () => void,
    private readonly now: () => number = Date.now,
  ) {}

  async overview(): Promise<MemoryOverviewResponse> {
    const now = this.now();
    const [messages, open, doneToday, statuses, failed, [state], facts, episodes, users] = await Promise.all([
      countBy(this.database, TABLES.message, 'conversationKey'),
      this.database.get(TABLES.segment, { status: 'open' }, ['conversationKey', 'tokenCount']),
      countBy(this.database, TABLES.segment, 'conversationKey', { status: 'done', processedAt: { $gte: startOfLocalDay(now) } }),
      countBy(this.database, TABLES.segment, 'status'),
      this.database.get(TABLES.segment, { status: 'failed' }, { sort: { closedAt: 'desc' }, limit: FAILED_LIMIT }),
      this.database.get(TABLES.maintenance, { key: CONSOLIDATION_KEY }),
      this.database.select(TABLES.fact, { invalidAt: { $exists: false } }).execute((row) => $.count(row.id)),
      this.database.select(TABLES.episode).execute((row) => $.count(row.id)),
      this.database.select(TABLES.profile).execute((row) => $.count(row.userKey)),
    ]);
    const openTokens = new Map(open.map((segment) => [segment.conversationKey, segment.tokenCount]));
    const keys = [...new Set([...messages.keys(), ...openTokens.keys()])].sort();
    const conversations = await Promise.all(keys.map(async (conversationKey) => {
      const enabled = this.segmenter.enabled(conversationKey);
      return {
        conversationKey, enabled, messages: messages.get(conversationKey) ?? 0,
        openTokens: openTokens.get(conversationKey) ?? 0,
        windowTokens: enabled ? await this.segmenter.windowTokens(conversationKey) : null,
        doneToday: doneToday.get(conversationKey) ?? 0,
      };
    }));
    const lastRunAt = state?.lastRunAt ?? null;
    const intervalMs = this.config.consolidationIntervalDays * 24 * 60 * 60 * 1000;
    return {
      conversations,
      totals: { messages: [...messages.values()].reduce((a, b) => a + b, 0), users, activeFacts: facts, episodes },
      segments: Object.fromEntries(statuses),
      failedSegments: failed.map(({ id, conversationKey, attempts, closedAt, lastError }) => ({ id, conversationKey, attempts, closedAt, lastError })),
      consolidation: {
        intervalDays: this.config.consolidationIntervalDays,
        lastRunAt,
        nextRunAt: nextNightlyAt(Math.max(now, (lastRunAt ?? 0) + intervalMs - 60 * 60 * 1000), this.config.nightlyHour),
        running: this.consolidator.isRunning,
        lastResult: (state?.lastResult as MemoryConsolidationResult | null) ?? null,
        lastError: state?.lastError ?? null,
      },
    };
  }

  async users(query?: string) {
    const needle = query?.trim().toLowerCase();
    const [profiles, counts] = await Promise.all([
      this.database.get(TABLES.profile, {}, { sort: { updatedAt: 'desc' } }),
      countBy(this.database, TABLES.fact, 'userKey', { invalidAt: { $exists: false } }),
    ]);
    return {
      users: profiles
        .filter((profile) => !needle || profile.userKey.includes(needle) || profile.displayName.toLowerCase().includes(needle))
        .slice(0, USER_LIMIT)
        .map((profile) => ({ userKey: profile.userKey, displayName: profile.displayName, activeFacts: counts.get(profile.userKey) ?? 0, updatedAt: profile.updatedAt })),
    };
  }

  async user(userKey: string) {
    const [[profile], [setting], facts, links] = await Promise.all([
      this.database.get(TABLES.profile, { userKey }),
      this.database.get(TABLES.userSetting, { userKey }),
      this.database.get(TABLES.fact, { userKey }, { sort: { validFrom: 'desc' }, limit: FACT_LIMIT }),
      this.database.get(TABLES.episodeParticipant, { userKey }, { sort: { episodeId: 'desc' }, limit: EPISODE_LIMIT }),
    ]);
    if (!profile && !facts.length && !links.length) return null;
    const episodes = links.length ? await this.database.get(TABLES.episode, { id: links.map((link) => link.episodeId) }, { sort: { endAt: 'desc' } }) : [];
    return {
      userKey, displayName: profile?.displayName ?? '', profile: [profile?.profile, profile?.relationship].filter(Boolean).join('\n'), profileDirty: profile?.dirty ?? false,
      privateOpen: setting?.privateOpen ?? false,
      facts: facts
        .sort((a, b) => Number(a.invalidAt !== null) - Number(b.invalidAt !== null) || b.validFrom - a.validFrom)
        .map(({ id, content, category, importance, sensitivity, origin, validFrom, invalidAt, invalidReason, recallCount }) =>
          ({ id, content, category, importance, sensitivity, origin, validFrom, invalidAt, invalidReason, recallCount })),
      episodes: episodes.map(({ id, conversationKey, summary, endAt, sensitivity }) => ({ id, conversationKey, summary, endAt, sensitivity })),
    };
  }

  /** Removes a fact outright, including its history, and lets the profile be rebuilt without it. */
  async deleteFact(id: number): Promise<boolean> {
    let deleted = false;
    await this.database.withTransaction(async (database) => {
      const [fact] = await database.get(TABLES.fact, { id });
      if (!fact) return;
      await database.set(TABLES.fact, { supersededBy: id }, { supersededBy: null });
      await database.remove(TABLES.fact, { id });
      await invalidateProfile(database, fact.userKey, '', this.now());
      deleted = true;
    });
    return deleted;
  }

  deleteUser(userKey: string) {
    return this.store.forgetUser(userKey);
  }

  async retrySegment(id: number): Promise<boolean> {
    const [segment] = await this.database.get(TABLES.segment, { id, status: 'failed' });
    if (!segment) return false;
    await this.database.set(TABLES.segment, { id }, { status: 'queued', attempts: 0, runAfter: this.now(), lastError: null });
    this.wakeWorker();
    return true;
  }

  consolidate() {
    return this.consolidator.run('manual');
  }
}
