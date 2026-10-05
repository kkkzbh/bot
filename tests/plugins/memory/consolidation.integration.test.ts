import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Context } from 'koishi';
import type { ModelRuntimeClient } from '../../../src/plugins/model-config/runtime-client.js';
import type { MemoryConfig, MemoryFact, MemorySensitivity } from '../../../src/types/memory.js';
import { MemoryAdminService } from '../../../src/plugins/memory/admin.js';
import { MemoryConsolidator } from '../../../src/plugins/memory/consolidation.js';
import { EmbeddingClient, fromVectorBuffer, toVectorBuffer } from '../../../src/plugins/memory/embedding-client.js';
import { ensureMemoryTables, TABLES } from '../../../src/plugins/memory/schema.js';
import { MemorySegmenter, nextNightlyAt } from '../../../src/plugins/memory/segmenter.js';
import { MemoryStore } from '../../../src/plugins/memory/store.js';

vi.mock('koishi', async () => (await import('node:module')).createRequire(import.meta.url)('koishi'));

const require = createRequire(import.meta.url);
const { Context: KoishiContext } = require('koishi') as typeof import('koishi');
const sqlite = require('@koishijs/plugin-database-sqlite').default;
const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date(2026, 8, 27, 4, 0, 0).getTime();
const ME = 'onebot:200';
const config: MemoryConfig = {
  retentionDays: 30, groupAllowlist: ['100'], privateEnabled: true, dailyBudget: 4, windowMinTokens: 1000, windowMaxTokens: 4000,
  globalDailyLimit: 60, nightlyHour: 4, expiryDays: 28, requestTimeoutMs: 1000, consolidationIntervalDays: 7, maxActiveFacts: 3,
  embeddingBaseUrl: 'http://embedding.test', embeddingApiKey: 'key', embeddingModel: 'model-v2',
};
let directory: string;
let ctx: Context;
let now: number;
let executeChat: Mock<ModelRuntimeClient['executeChat']>;
let resolve: Mock<ModelRuntimeClient['resolve']>;
let consolidator: MemoryConsolidator;
let embedded: string[];

const embeddings = () => new EmbeddingClient({
  baseUrl: 'http://embedding.test', apiKey: 'key', model: 'model-v2',
  fetch: (async (_url: unknown, init?: RequestInit) => {
    const { input } = JSON.parse(String(init!.body)) as { input: string[] };
    embedded.push(...input);
    return new Response(JSON.stringify({ data: input.map((_, index) => ({ index, embedding: [0, 0, 1] })) }), { status: 200 });
  }) as typeof fetch,
});

async function fact(content: string, vector: number[], changes: Partial<MemoryFact> & { sensitivity?: MemorySensitivity } = {}) {
  return ctx.database.create(TABLES.fact, {
    userKey: ME, content, category: 'preference', importance: 3, sensitivity: 'open', origin: 'self_statement',
    sourceConversationKey: 'onebot:300:group:100', sourceMessageIds: [], validFrom: NOW - DAY, invalidAt: null, invalidReason: null,
    supersededBy: null, embedding: toVectorBuffer(Float32Array.from(vector)), embeddingModel: 'model-v2', recallCount: 0,
    lastRecalledAt: null, createdAt: NOW - DAY, updatedAt: NOW - DAY, ...changes,
  });
}

beforeEach(async () => {
  await mkdir('.runtime/tmp', { recursive: true });
  directory = await mkdtemp(join(process.cwd(), '.runtime/tmp/memory-consolidation-'));
  ctx = new KoishiContext();
  ctx.plugin(sqlite, { path: join(directory, 'memory.db') });
  ensureMemoryTables(ctx);
  await ctx.start();
  await ctx.model.prepared();
  now = NOW;
  embedded = [];
  executeChat = vi.fn(async () => ({ text: JSON.stringify({ profile: '小王，大三学生，喜欢吃辣。' }) }));
  resolve = vi.fn(() => ({ mode: 'inheritMain' }) as unknown as ReturnType<ModelRuntimeClient['resolve']>);
  consolidator = new MemoryConsolidator(ctx.database, config, { resolve, executeChat }, embeddings(), { info: vi.fn(), warn: vi.fn() }, () => now);
});

afterEach(async () => {
  await ctx.stop();
  await rm(directory, { recursive: true, force: true });
});

it('merges near duplicates, decays unused trivia over the cap, and rebuilds the profile from open facts', async () => {
  const older = await fact('用户喜欢吃辣', [1, 0, 0], { validFrom: NOW - 3 * DAY });
  const newer = await fact('用户很喜欢吃辣', [0.999, 0.04, 0], { validFrom: NOW - DAY });
  const keptPrivate = await fact('用户很喜欢吃辣（私聊）', [1, 0, 0], { sensitivity: 'private' });
  const trivia = await fact('用户昨天吃了面', [0, 1, 0], { importance: 1, validFrom: NOW - 120 * DAY });
  const recent = await fact('用户明天考试', [0, 0.6, 0.8], { importance: 2 });
  const important = await fact('用户是大三学生', [0.6, 0, 0.8], { importance: 5, validFrom: NOW - 200 * DAY });
  await ctx.database.upsert(TABLES.profile, [{ userKey: ME, displayName: '小王', profile: '', dirty: true, updatedAt: NOW }]);

  const result = await consolidator.run('schedule');

  expect(result).toMatchObject({ users: 1, merged: 1, decayed: 1, profiles: 1, reembedded: 0, failures: [] });
  const rows = new Map((await ctx.database.get(TABLES.fact, {})).map((row) => [row.id, row]));
  expect(rows.get(older.id)).toMatchObject({ invalidReason: 'merged', supersededBy: newer.id });
  expect(rows.get(trivia.id)).toMatchObject({ invalidReason: 'decay' });
  for (const id of [newer.id, keptPrivate.id, recent.id, important.id]) expect(rows.get(id)!.invalidAt).toBeNull();
  const prompt = String(executeChat.mock.calls[0]![0].request.messages[1]!.content);
  expect(prompt).toBe('名字：小王\n- 用户是大三学生\n- 用户很喜欢吃辣\n- 用户明天考试');
  expect(await ctx.database.get(TABLES.profile, {})).toEqual([expect.objectContaining({ profile: '小王，大三学生，喜欢吃辣。', dirty: false })]);
  expect((await ctx.database.get(TABLES.maintenance, {}))[0]).toMatchObject({ key: 'consolidation', lastRunAt: NOW, lastResult: expect.objectContaining({ merged: 1 }) });
});

it('re-embeds vectors of an older model and keeps profiles dirty while extraction is disabled', async () => {
  const stale = await fact('用户喜欢猫', [1, 0, 0], { embeddingModel: 'model-v1' });
  await ctx.database.upsert(TABLES.profile, [{ userKey: ME, displayName: '小王', profile: '旧画像', dirty: true, updatedAt: NOW }]);
  resolve.mockReturnValue({ mode: 'disabled' } as unknown as ReturnType<ModelRuntimeClient['resolve']>);

  expect(await consolidator.run('manual')).toMatchObject({ reembedded: 1, profiles: 0, failures: [] });

  const [row] = await ctx.database.get(TABLES.fact, { id: stale.id });
  expect(row!.embeddingModel).toBe('model-v2');
  expect(Array.from(fromVectorBuffer(row!.embedding))).toEqual([0, 0, 1]);
  expect(embedded).toEqual(['用户喜欢猫']);
  expect(await ctx.database.get(TABLES.profile, {})).toEqual([expect.objectContaining({ profile: '', dirty: true })]);
});

it('records the failing user and stage and runs only once the interval has passed', async () => {
  await fact('用户喜欢吃辣', [1, 0, 0]);
  await ctx.database.upsert(TABLES.profile, [{ userKey: ME, displayName: '小王', profile: '', dirty: true, updatedAt: NOW }]);
  executeChat.mockRejectedValueOnce(Object.assign(new Error('upstream HTTP 429'), { status: 429 }));
  expect(await consolidator.due()).toBe(true);

  const result = await consolidator.run('schedule');
  expect(result.failures).toMatchObject([{ userKey: ME, stage: 'profile', message: 'upstream HTTP 429', diagnostic: { operation: 'consolidate', stage: 'profile' } }]);
  expect((await ctx.database.get(TABLES.maintenance, {}))[0]!.lastResult).toEqual(result);

  now = NOW + 6 * DAY;
  expect(await consolidator.due()).toBe(false);
  now = NOW + 7 * DAY - 60 * 60 * 1000;
  expect(await consolidator.due()).toBe(true);
});

it('summarizes conversations, segments and consolidation for the admin page', async () => {
  const embeddingClient = embeddings();
  const store = new MemoryStore(ctx.database, embeddingClient, embeddingClient, () => now);
  const segmenter = new MemorySegmenter(ctx.database, config, () => now, () => {});
  const wake = vi.fn();
  const admin = new MemoryAdminService(ctx.database, config, store, segmenter, consolidator, wake, () => now);
  for (const [conversationKey, count] of [['onebot:300:group:100', 3], ['onebot:300:group:555', 1]] as const) {
    for (let i = 0; i < count; i++) {
      await ctx.database.create(TABLES.message, {
        conversationKey, isDirect: false, platformMessageId: `${conversationKey}-${i}`, senderKey: ME, senderName: '小王', fromBot: false,
        replyToUserKeys: [], at: NOW - 60_000, text: '你好', media: [], sensitivity: 'open', segmentId: null,
      });
    }
  }
  const failed = await ctx.database.create(TABLES.segment, {
    conversationKey: 'onebot:300:group:100', status: 'failed', trigger: 'window', tokenCount: 10, messageCount: 3, firstAt: NOW, lastAt: NOW,
    closedAt: NOW, runAfter: NOW, processedAt: null, attempts: 3, outcome: null, lastError: { stage: 'extract', message: 'HTTP 503' },
  });
  await fact('用户喜欢吃辣', [1, 0, 0]);
  await ctx.database.upsert(TABLES.profile, [{ userKey: ME, displayName: '小王', profile: '', dirty: false, updatedAt: NOW }]);

  const overview = await admin.overview();
  expect(overview.conversations).toEqual([
    { conversationKey: 'onebot:300:group:100', enabled: true, messages: 3, openTokens: 0, windowTokens: 1000, doneToday: 0 },
    { conversationKey: 'onebot:300:group:555', enabled: false, messages: 1, openTokens: 0, windowTokens: null, doneToday: 0 },
  ]);
  expect(overview.totals).toEqual({ messages: 4, users: 1, activeFacts: 1, episodes: 0 });
  expect(overview.segments).toEqual({ failed: 1 });
  expect(overview.failedSegments).toEqual([{ id: failed.id, conversationKey: 'onebot:300:group:100', attempts: 3, closedAt: NOW, lastError: { stage: 'extract', message: 'HTTP 503' } }]);
  expect(overview.consolidation).toMatchObject({ intervalDays: 7, lastRunAt: null, nextRunAt: nextNightlyAt(NOW, 4), running: false });
  expect((await admin.users('小王')).users).toEqual([{ userKey: ME, displayName: '小王', activeFacts: 1, updatedAt: NOW }]);
  expect(await admin.users('nobody')).toEqual({ users: [] });

  expect(await admin.retrySegment(failed.id)).toBe(true);
  expect((await ctx.database.get(TABLES.segment, { id: failed.id }))[0]).toMatchObject({ status: 'queued', attempts: 0, lastError: null });
  expect(wake).toHaveBeenCalledOnce();
  expect(await admin.retrySegment(failed.id)).toBe(false);
});

it('reuses only recent public participant episodes for the relationship without adding model calls', async () => {
  await fact('用户喜欢吃辣', [1, 0, 0]);
  await ctx.database.upsert(TABLES.profile, [{ userKey: ME, displayName: '小王', profile: '', dirty: true, updatedAt: NOW }]);
  for (const [summary, sensitivity, age, linked] of [
    ['小王讨论周末的演出，bot 答应帮他检查海报。', 'open', 1, true],
    ['私聊话题', 'private', 1, true],
    ['敏感话题', 'sensitive', 1, true],
    ['过时话题', 'open', 31, true],
    ['别人的对话', 'open', 1, false],
  ] as const) {
    const episode = await ctx.database.create(TABLES.episode, {
      conversationKey: 'onebot:300:group:100', segmentId: 1, participants: linked ? [ME] : ['onebot:201'],
      startAt: NOW - age * DAY, endAt: NOW - age * DAY, summary, keyMessageIds: [], sensitivity,
      embedding: toVectorBuffer(new Float32Array([1, 0, 0])), embeddingModel: 'model-v2', createdAt: NOW,
    });
    await ctx.database.create(TABLES.episodeParticipant, { episodeId: episode.id, userKey: linked ? ME : 'onebot:201' });
  }
  await consolidator.run('manual');
  expect(executeChat).toHaveBeenCalledOnce();
  expect(String(executeChat.mock.calls[0]![0].request.messages[1]!.content)).not.toContain('海报');
  expect((await ctx.database.get(TABLES.profile, { userKey: ME }))[0]).toMatchObject({
    profile: '小王，大三学生，喜欢吃辣。', relationship: '2026-09-26：小王讨论周末的演出，bot 答应帮他检查海报。', dirty: false,
  });
});
