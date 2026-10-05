import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Context } from 'koishi';
import type { ModelRuntimeClient } from '../../../src/plugins/model-config/runtime-client.js';
import type { MemoryConfig, MemoryMessage } from '../../../src/types/memory.js';
import { EmbeddingClient, fromVectorBuffer, toVectorBuffer } from '../../../src/plugins/memory/embedding-client.js';
import { ensureMemoryTables, TABLES } from '../../../src/plugins/memory/schema.js';
import { nextNightlyAt } from '../../../src/plugins/memory/segmenter.js';
import { MemoryExtractionWorker } from '../../../src/plugins/memory/worker.js';

vi.mock('koishi', async () => (await import('node:module')).createRequire(import.meta.url)('koishi'));

const require = createRequire(import.meta.url);
const { Context: KoishiContext } = require('koishi') as typeof import('koishi');
const sqlite = require('@koishijs/plugin-database-sqlite').default;
const NOW = new Date(2026, 8, 27, 10, 0, 0).getTime();
const GROUP = 'onebot:300:group:100';
const config: MemoryConfig = {
  retentionDays: 30, groupAllowlist: ['100'], privateEnabled: true, dailyBudget: 4,
  windowMinTokens: 1000, windowMaxTokens: 4000, globalDailyLimit: 60, nightlyHour: 4, expiryDays: 28,
  requestTimeoutMs: 1000, consolidationIntervalDays: 7, maxActiveFacts: 300, embeddingBaseUrl: 'http://embedding.test', embeddingApiKey: 'key', embeddingModel: 'test-embedding',
};
let directory: string;
let ctx: Context;
let executeChat: Mock<ModelRuntimeClient['executeChat']>;
let resolve: Mock<ModelRuntimeClient['resolve']>;
let embedded: string[];
let worker: MemoryExtractionWorker;

/** One axis per topic keyword, so similarity follows the topic. */
function vectorFor(text: string): number[] {
  const axes = ['辣', '考研', '猫'].map((keyword) => (text.includes(keyword) ? 1 : 0));
  const vector = axes.some(Boolean) ? [...axes, 0] : [0, 0, 0, 1];
  const norm = Math.hypot(...vector);
  return vector.map((value) => value / norm);
}

const embeddingFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
  const { input } = JSON.parse(String(init!.body)) as { input: string[] };
  embedded.push(...input);
  return new Response(JSON.stringify({ data: input.map((text, index) => ({ index, embedding: vectorFor(text) })) }), { status: 200 });
});

async function seedSegment(lines: Array<[sender: string, name: string, text: string]>, status = 'queued') {
  const segment = await ctx.database.create(TABLES.segment, {
    conversationKey: GROUP, status: status as 'queued', trigger: 'window', tokenCount: 1000, messageCount: lines.length,
    firstAt: NOW, lastAt: NOW, closedAt: NOW, runAfter: NOW, processedAt: null, attempts: 0, outcome: null, lastError: null,
  });
  const messages: MemoryMessage[] = [];
  for (const [index, [sender, name, text]] of lines.entries()) {
    const fromBot = sender === '300';
    messages.push(await ctx.database.create(TABLES.message, {
      conversationKey: GROUP, isDirect: false, platformMessageId: `s${segment.id}-${index}`, senderKey: `onebot:${sender}`,
      senderName: name, fromBot, replyToUserKeys: fromBot ? ['onebot:200'] : [], at: NOW + index * 60_000, text, media: [],
      sensitivity: 'open', segmentId: segment.id,
    }));
  }
  return { segment, messages };
}

async function seedFact(userKey: string, content: string) {
  return ctx.database.create(TABLES.fact, {
    userKey, content, category: 'preference', importance: 3, sensitivity: 'open', origin: 'self_statement',
    sourceConversationKey: GROUP, sourceMessageIds: [], validFrom: NOW - 1, invalidAt: null, invalidReason: null,
    supersededBy: null, embedding: toVectorBuffer(Float32Array.from(vectorFor(content))), embeddingModel: 'test-embedding',
    recallCount: 0, lastRecalledAt: null, createdAt: NOW - 1, updatedAt: NOW - 1,
  });
}

beforeEach(async () => {
  await mkdir('.runtime/tmp', { recursive: true });
  directory = await mkdtemp(join(process.cwd(), '.runtime/tmp/memory-worker-'));
  ctx = new KoishiContext();
  ctx.plugin(sqlite, { path: join(directory, 'memory.db') });
  ensureMemoryTables(ctx);
  await ctx.start();
  await ctx.model.prepared();
  embedded = [];
  executeChat = vi.fn();
  resolve = vi.fn(() => ({ mode: 'inheritMain', target: { model: { contextSize: 128000 } } }) as unknown as ReturnType<ModelRuntimeClient['resolve']>);
  const embeddings = new EmbeddingClient({ baseUrl: config.embeddingBaseUrl, apiKey: 'key', model: 'test-embedding', fetch: embeddingFetch as typeof fetch });
  worker = new MemoryExtractionWorker(ctx.database, config, { resolve, executeChat }, embeddings, { info: vi.fn(), warn: vi.fn() }, () => NOW);
});

afterEach(async () => {
  await worker.stop();
  await ctx.stop();
  await rm(directory, { recursive: true, force: true });
});

it('writes grounded episodes and facts, supersedes updated facts and rejects misattributed ones', async () => {
  const spicy = await seedFact('onebot:200', '用户喜欢吃辣');
  const { segment, messages: [m1, m2, m3, m4, m5] } = await seedSegment([
    ['200', '小王', '我最近不太能吃辣了，胃不好'],
    ['201', '阿祥', '小王下周要去考研复试'],
    ['200', '小王', '对，我考研复试在杭州'],
    ['201', '阿祥', '我家猫叫团子'],
    ['201', '阿祥', '哈哈哈哈好可爱的名字'],
    ['200', '小王', '团子这名字真好听'],
    ['300', 'bot', '复试加油'],
  ]);
  executeChat.mockResolvedValue({ text: JSON.stringify({
    episodes: [
      { summary: '小王说自己考研复试在杭州，阿祥介绍了自家的猫团子。', participants: ['200', '201'], messageIds: [m3!.id, m4!.id], sensitive: false },
      { summary: '不存在的人', participants: ['999'], messageIds: [m1!.id], sensitive: false },
    ],
    facts: [
      { op: 'update', speakerId: '200', factId: spicy.id, content: '用户胃不好，最近不太能吃辣', category: 'preference', importance: 3, sensitive: true, origin: 'self_statement', evidence: [m1!.id] },
      { op: 'add', speakerId: '200', factId: null, content: '用户下周考研复试', category: 'plan', importance: 4, sensitive: false, origin: 'self_statement', evidence: [m2!.id] },
      { op: 'add', speakerId: '200', factId: null, content: '用户的考研复试在杭州', category: 'plan', importance: 4, sensitive: false, origin: 'self_statement', evidence: [m3!.id] },
      { op: 'add', speakerId: '201', factId: null, content: '用户养了一只叫团子的猫', category: 'fact', importance: 3, sensitive: false, origin: 'self_statement', evidence: [m4!.id, m5!.id] },
      { op: 'update', speakerId: '201', factId: spicy.id, content: '用户不吃辣', category: 'preference', importance: 3, sensitive: false, origin: 'self_statement', evidence: [m5!.id] },
    ],
  }) });

  expect(await worker.runOnce()).toBe(true);

  const [request] = executeChat.mock.calls[0]!;
  expect(request.workload).toBe('memory.extract');
  const prompt = String(request.request.messages[1]!.content);
  expect(prompt).toContain('本段最后一条消息的日期：2026-09-27（星期日）');
  expect(prompt).toContain(`#${m1!.id} 2026-09-27 10:00 小王(200)：我最近不太能吃辣了，胃不好`);
  expect(prompt).toContain('bot → 小王(200)：复试加油');
  expect(prompt).toContain(`小王(200)：\nF${spicy.id} [preference] 用户喜欢吃辣`);
  // Only 小王 has facts to compare; stored texts are embedded without the query instruction.
  expect(embedded.filter((text) => text.startsWith('Instruct:'))).toHaveLength(1);
  expect(embedded[0]).toMatch(/^Instruct:[\s\S]*Query:我最近不太能吃辣了，胃不好\n对，我考研复试在杭州\n团子这名字真好听$/);
  expect(embedded.slice(1)).toEqual([
    '小王说自己考研复试在杭州，阿祥介绍了自家的猫团子。', '用户胃不好，最近不太能吃辣', '用户的考研复试在杭州', '用户养了一只叫团子的猫',
  ]);

  const facts = await ctx.database.get(TABLES.fact, {}, { sort: { id: 'asc' } });
  expect(facts.map(({ id, userKey, content, sensitivity, invalidAt, invalidReason, supersededBy, sourceMessageIds }) =>
    ({ id, userKey, content, sensitivity, invalidAt, invalidReason, supersededBy, sourceMessageIds }))).toEqual([
    { id: spicy.id, userKey: 'onebot:200', content: '用户喜欢吃辣', sensitivity: 'open', invalidAt: NOW, invalidReason: 'superseded', supersededBy: spicy.id + 1, sourceMessageIds: [] },
    { id: spicy.id + 1, userKey: 'onebot:200', content: '用户胃不好，最近不太能吃辣', sensitivity: 'sensitive', invalidAt: null, invalidReason: null, supersededBy: null, sourceMessageIds: [m1!.id] },
    { id: spicy.id + 2, userKey: 'onebot:200', content: '用户的考研复试在杭州', sensitivity: 'open', invalidAt: null, invalidReason: null, supersededBy: null, sourceMessageIds: [m3!.id] },
    { id: spicy.id + 3, userKey: 'onebot:201', content: '用户养了一只叫团子的猫', sensitivity: 'open', invalidAt: null, invalidReason: null, supersededBy: null, sourceMessageIds: [m4!.id, m5!.id] },
  ]);
  expect(Array.from(fromVectorBuffer(facts[3]!.embedding))).toEqual(vectorFor('用户养了一只叫团子的猫').map(Math.fround));

  const episodes = await ctx.database.get(TABLES.episode, {});
  expect(episodes.map(({ participants, keyMessageIds, sensitivity, startAt, endAt }) => ({ participants, keyMessageIds, sensitivity, startAt, endAt }))).toEqual([
    { participants: ['onebot:200', 'onebot:201'], keyMessageIds: [m3!.id, m4!.id], sensitivity: 'open', startAt: m3!.at, endAt: m4!.at },
  ]);
  expect((await ctx.database.get(TABLES.episodeParticipant, {})).map((row) => row.userKey).sort()).toEqual(['onebot:200', 'onebot:201']);
  expect((await ctx.database.get(TABLES.message, { sensitivity: 'sensitive' })).map((row) => row.id)).toEqual([m1!.id]);
  expect((await ctx.database.get(TABLES.profile, {}, { sort: { userKey: 'asc' } })).map(({ userKey, displayName, dirty }) => ({ userKey, displayName, dirty }))).toEqual([
    { userKey: 'onebot:200', displayName: '小王', dirty: true },
    { userKey: 'onebot:201', displayName: '阿祥', dirty: true },
  ]);
  const [done] = await ctx.database.get(TABLES.segment, { id: segment.id });
  expect(done).toMatchObject({ status: 'done', processedAt: NOW, attempts: 1, lastError: null });
  expect(done!.outcome).toEqual({
    episodes: 1, facts: { add: 2, update: 1, invalidate: 0 }, rejected: 3,
    rejectedReasons: {
      'no participant spoke in this segment': 1,
      'evidence lacks the speaker\'s own message': 1,
      'referenced fact is not a candidate of this speaker': 1,
    },
  });
  expect(await worker.runOnce()).toBe(false);
});

it('skips a segment without enough meaningful messages without calling the model', async () => {
  const { segment } = await seedSegment([['200', '小王', '哈哈'], ['201', '阿祥', '😂😂'], ['200', '小王', '在吗在吗']]);

  expect(await worker.runOnce()).toBe(true);

  expect(executeChat).not.toHaveBeenCalled();
  expect((await ctx.database.get(TABLES.segment, { id: segment.id }))[0]).toMatchObject({ status: 'skipped', outcome: { skipped: true, reason: 'only 1 meaningful messages' } });
});

const substantive: Array<[string, string, string]> = [
  ['200', '小王', '周末去爬泰山吧'], ['201', '阿祥', '好啊几点出发'], ['200', '小王', '早上七点在南门集合'],
  ['201', '阿祥', '我带点吃的过去'], ['200', '小王', '记得带雨衣，可能下雨'],
];

it('keeps the failing stage and upstream status, retries with backoff, then fails', async () => {
  const { segment } = await seedSegment(substantive);
  executeChat.mockRejectedValue(Object.assign(new Error('upstream HTTP 503'), { status: 503 }));

  await worker.runOnce();
  const [retry] = await ctx.database.get(TABLES.segment, { id: segment.id });
  expect(retry).toMatchObject({ status: 'queued', attempts: 1, runAfter: NOW + 5 * 60_000 });
  expect(retry!.lastError).toMatchObject({ operation: 'extract', stage: 'extract', message: 'upstream HTTP 503' });

  for (const attempt of [2, 3]) {
    await ctx.database.set(TABLES.segment, { id: segment.id }, { runAfter: NOW });
    await worker.runOnce();
    expect((await ctx.database.get(TABLES.segment, { id: segment.id }))[0]).toMatchObject({ attempts: attempt, status: attempt === 3 ? 'failed' : 'queued' });
  }
});

it('reports the embedding service status when candidate lookup fails', async () => {
  await seedFact('onebot:200', '用户喜欢爬山');
  const { segment } = await seedSegment(substantive);
  embeddingFetch.mockResolvedValueOnce(new Response('unauthorized', { status: 401 }));

  await worker.runOnce();

  expect(executeChat).not.toHaveBeenCalled();
  expect((await ctx.database.get(TABLES.segment, { id: segment.id }))[0]!.lastError).toMatchObject({
    stage: 'embedding', message: 'embedding service returned HTTP 401', detail: { httpStatus: 401, providerMessage: 'unauthorized' },
  });
});

it('leaves segments queued while extraction is disabled and defers them past the daily limit', async () => {
  const { segment } = await seedSegment(substantive);
  resolve.mockReturnValueOnce({ mode: 'disabled', target: null } as unknown as ReturnType<ModelRuntimeClient['resolve']>);
  expect(await worker.runOnce()).toBe(false);
  expect((await ctx.database.get(TABLES.segment, { id: segment.id }))[0]).toMatchObject({ status: 'queued', attempts: 0 });

  await ctx.database.create(TABLES.segment, {
    conversationKey: GROUP, status: 'done', trigger: 'window', tokenCount: 0, messageCount: 0, firstAt: NOW, lastAt: NOW,
    closedAt: NOW, runAfter: NOW, processedAt: NOW, attempts: 1, outcome: null, lastError: null,
  });
  const limited = new MemoryExtractionWorker(ctx.database, { ...config, globalDailyLimit: 1 }, { resolve, executeChat },
    new EmbeddingClient({ baseUrl: 'http://embedding.test', apiKey: 'key', model: 'test-embedding', fetch: embeddingFetch as typeof fetch }), { info: vi.fn(), warn: vi.fn() }, () => NOW);
  expect(await limited.runOnce()).toBe(true);
  expect(executeChat).not.toHaveBeenCalled();
  expect((await ctx.database.get(TABLES.segment, { id: segment.id }))[0]).toMatchObject({ status: 'queued', runAfter: nextNightlyAt(NOW, 4) });
});
