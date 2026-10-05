import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Context as KoishiContext, Session } from 'koishi';
import type { ModelRuntimeClient } from '../../../src/plugins/model-config/runtime-client.js';
import { EmbeddingClient } from '../../../src/plugins/memory/embedding-client.js';
import { ensureMemoryTables, TABLES } from '../../../src/plugins/memory/schema.js';
import { MemoryStore } from '../../../src/plugins/memory/store.js';
import { MemoryExtractionWorker } from '../../../src/plugins/memory/worker.js';
import { recallForTurn } from '../../../src/plugins/memory/context.js';
import { MemoryConsolidator } from '../../../src/plugins/memory/consolidation.js';

vi.mock('koishi', async () => (await import('node:module')).createRequire(import.meta.url)('koishi'));
const require = createRequire(import.meta.url);
const { Context } = require('koishi');
const sqlite = require('@koishijs/plugin-database-sqlite').default;
const GROUP = 'onebot:300:group:100';
const USER = 'onebot:200';
const config = {
  retentionDays: 30, groupAllowlist: ['100'], privateEnabled: true, dailyBudget: 4,
  windowMinTokens: 1000, windowMaxTokens: 4000, globalDailyLimit: 60, nightlyHour: 4, expiryDays: 28,
  requestTimeoutMs: 1000, consolidationIntervalDays: 7, maxActiveFacts: 300,
  embeddingBaseUrl: 'http://embedding.test', embeddingApiKey: 'test', embeddingModel: 'test',
};
const logger = { info: vi.fn(), warn: vi.fn() };
let ctx: KoishiContext, directory: string, now: number, store: MemoryStore;
const embeddings = new EmbeddingClient({
  baseUrl: 'http://embedding.test', apiKey: 'test', model: 'test',
  fetch: (async (_url, init) => {
    const { input } = JSON.parse(String(init!.body));
    return new Response(JSON.stringify({ data: input.map((_: string, index: number) => ({ index, embedding: [1, 0] })) }));
  }) as typeof fetch,
});
const access = { requesterKey: USER, conversationKey: GROUP, isDirect: false, privateOpen: false };
const resolve = () => ({ mode: 'inheritMain', target: { model: { contextSize: 128000 } } }) as ReturnType<ModelRuntimeClient['resolve']>;
type Runtime = Pick<ModelRuntimeClient, 'resolve' | 'executeChat'>;

beforeEach(async () => {
  now = new Date(2026, 8, 27, 10, 0, 0).getTime();
  await mkdir(join(process.cwd(), '.runtime/tmp'), { recursive: true });
  directory = await mkdtemp(join(process.cwd(), '.runtime/tmp/memory-consistency-'));
  ctx = new Context();
  ctx.plugin(sqlite, { path: join(directory, 'audit.db') });
  ensureMemoryTables(ctx);
  await ctx.start(); await ctx.model.prepared();
  store = new MemoryStore(ctx.database, embeddings, embeddings, () => now);
});
afterEach(async () => { await ctx.stop(); await rm(directory, { recursive: true, force: true }); });

async function seed() {
  const segment = await ctx.database.create(TABLES.segment, {
    conversationKey: GROUP, status: 'queued', trigger: 'window', tokenCount: 1000, messageCount: 5,
    firstAt: now, lastAt: now, closedAt: now, runAfter: now, processedAt: null,
    attempts: 0, outcome: null, lastError: null,
  });
  const lines = ['我喜欢每天骑车上学', '我平时周末参加徒步', '我最近开始学习画画', '我喜欢阅读科幻小说', '我准备明年参加比赛'];
  const messages = [];
  for (const [index, text] of lines.entries()) messages.push(await ctx.database.create(TABLES.message, {
    conversationKey: GROUP, isDirect: false, platformMessageId: `m${index}`, senderKey: USER, senderName: '测试用户',
    fromBot: false, replyToUserKeys: [], at: now + index, text, media: [], sensitivity: 'open', segmentId: segment.id,
  }));
  return { segment, response: { text: JSON.stringify({
    episodes: [{ summary: '测试用户介绍了骑车上学的习惯', participants: ['200'], messageIds: [messages[0]!.id], sensitive: false }],
    facts: [{ op: 'add', speakerId: '200', factId: null, content: '用户每天骑车上学', category: 'preference', importance: 3,
      sensitive: false, origin: 'self_statement', evidence: [messages[0]!.id] }],
  }) } };
}

it('stops injecting a forgotten fact through its derived profile', async () => {
  const { fact } = await store.remember(access, { content: '用户每天骑车上学', category: 'preference', sensitive: false, displayName: '测试用户' });
  const runtime = { resolve, executeChat: async () => ({ text: JSON.stringify({ profile: '测试用户每天骑车上学。' }) }) };
  await new MemoryConsolidator(ctx.database, config, runtime as Runtime, embeddings, logger, () => now).run('manual');
  expect(await store.forget(USER, fact.id)).toBe(true);
  expect(await store.activeFacts(USER)).toHaveLength(0);
  const recalled = await recallForTurn(store, {
    platform: 'onebot', bot: { selfId: '300' }, guildId: '100', channelId: '100', isDirect: false,
    userId: '200', elements: [],
  } as unknown as Session, '你还记得我怎么上学吗', logger);
  expect(recalled.context).toBeNull();
});

it('rolls back the results when completing a segment fails, then retries once', async () => {
  const { response } = await seed();
  let failDone = true;
  const wrap = (db: any): any => new Proxy(db, { get(target, key) {
    if (key === 'withTransaction') return (callback: (transaction: any) => Promise<void>) => target.withTransaction((transaction: any) => callback(wrap(transaction)));
    if (key === 'set') return async (...args: any[]) => {
      if (args[0] === TABLES.segment && args[2].status === 'done' && failDone) {
        failDone = false; throw new Error('simulated completion persistence failure');
      }
      return target.set(...args);
    };
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } });
  const database = wrap(ctx.database);
  const worker = new MemoryExtractionWorker(database, config, { resolve, executeChat: async () => response } as Runtime, embeddings, logger, () => now);
  try {
    await worker.runOnce();
    expect(await ctx.database.get(TABLES.episode, {})).toHaveLength(0);
    expect(await store.activeFacts(USER)).toHaveLength(0);
    expect((await ctx.database.get(TABLES.segment, {}))[0].status).toBe('queued');
    now += 5 * 60_000;
    await worker.runOnce();
    expect(await ctx.database.get(TABLES.episode, {})).toHaveLength(1);
    expect(await store.activeFacts(USER)).toHaveLength(1);
  } finally { await worker.stop(); }
});

it('does not recreate erased user data when an extraction is already in flight', async () => {
  const { response } = await seed();
  let entered!: () => void, release!: (value: any) => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const result = new Promise<any>(resolve => { release = resolve; });
  const worker = new MemoryExtractionWorker(ctx.database, config, { resolve, executeChat: () => { entered(); return result; } } as Runtime, embeddings, logger, () => now);
  try {
    const running = worker.runOnce(); await started;
    await store.forgetUser(USER);
    expect(await ctx.database.get(TABLES.message, {})).toHaveLength(0);
    expect(await store.activeFacts(USER)).toHaveLength(0);
    release(response); await running;
    expect(await store.activeFacts(USER)).toHaveLength(0);
    expect(await ctx.database.get(TABLES.profile, { userKey: USER })).toHaveLength(0);
    expect(await ctx.database.get(TABLES.episode, {})).toHaveLength(0);
  } finally { await worker.stop(); }
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

it.each(['forget', 'replace', 'erase'] as const)('discards a profile built before a concurrent %s', async (mutation) => {
  const { fact } = await store.remember(access, { content: '用户每天骑车上学', category: 'preference', sensitive: false, displayName: '测试用户' });
  const started = deferred<void>();
  const response = deferred<{ text: string }>();
  const runtime = { resolve, executeChat: () => { started.resolve(); return response.promise; } } as Runtime;
  const consolidator = new MemoryConsolidator(ctx.database, config, runtime, embeddings, logger, () => now);
  const running = consolidator.run('manual');
  await started.promise;
  if (mutation === 'forget') await store.forget(USER, fact.id);
  else if (mutation === 'erase') await store.forgetUser(USER);
  else await store.remember(access, { content: '用户现在步行上学', category: 'preference', sensitive: false, displayName: '测试用户' });
  response.resolve({ text: JSON.stringify({ profile: '测试用户每天骑车上学。' }) });
  expect((await running).profiles).toBe(0);
  const profiles = await ctx.database.get(TABLES.profile, { userKey: USER });
  if (mutation === 'erase') expect(profiles).toEqual([]);
  else expect(profiles).toEqual([expect.objectContaining({ profile: '', dirty: true })]);
});

it('rejects an explicit remember started before complete erasure', async () => {
  const entered = deferred<void>();
  const response = deferred<Response>();
  const delayed = new EmbeddingClient({ baseUrl: 'http://embedding.test', apiKey: 'test', model: 'test',
    fetch: async () => { entered.resolve(); return response.promise; } });
  const pendingStore = new MemoryStore(ctx.database, embeddings, delayed, () => now);
  const remembered = pendingStore.remember(access, { content: '用户每天骑车上学', category: 'preference', sensitive: false, displayName: '测试用户' });
  await entered.promise;
  await store.forgetUser(USER);
  response.resolve(new Response(JSON.stringify({ data: [{ index: 0, embedding: [1, 0] }] })));
  await expect(remembered).rejects.toMatchObject({ stage: 'changed' });
  expect(await store.activeFacts(USER)).toEqual([]);
  expect(await ctx.database.get(TABLES.profile, { userKey: USER })).toEqual([]);
});

it('fences an old worker result when a replacement recovers the same segment', async () => {
  const { response } = await seed();
  const entered = deferred<void>();
  const delayed = deferred<typeof response>();
  const old = new MemoryExtractionWorker(ctx.database, config, { resolve, executeChat: () => { entered.resolve(); return delayed.promise; } } as Runtime, embeddings, logger, () => now);
  const replacement = new MemoryExtractionWorker(ctx.database, config, { resolve, executeChat: async () => response } as Runtime, embeddings, logger, () => now);
  try {
    const running = old.runOnce(); await entered.promise;
    await replacement.start(); await replacement.idle();
    delayed.resolve(response); await running;
    expect(await ctx.database.get(TABLES.episode, {})).toHaveLength(1);
    expect(await store.activeFacts(USER)).toHaveLength(1);
    expect(await ctx.database.get(TABLES.segment, {})).toEqual([expect.objectContaining({ status: 'done', runToken: null })]);
  } finally { delayed.resolve(response); await old.stop(); await replacement.stop(); }
});

it('discards a relationship being rebuilt when another participant erases the shared episode', async () => {
  await store.remember(access, { content: '用户喜欢演出', category: 'preference', sensitive: false, displayName: '测试用户' });
  const episode = await ctx.database.create(TABLES.episode, {
    conversationKey: GROUP, segmentId: 1, participants: [USER, 'onebot:201'], startAt: now, endAt: now,
    summary: '两人讨论演出，bot 答应检查海报', keyMessageIds: [], sensitivity: 'open',
    embedding: new Float32Array([1, 0]).buffer, embeddingModel: 'test', createdAt: now,
  });
  for (const userKey of episode.participants) await ctx.database.create(TABLES.episodeParticipant, { episodeId: episode.id, userKey });
  const entered = deferred<void>();
  const response = deferred<{ text: string }>();
  const consolidator = new MemoryConsolidator(ctx.database, config, { resolve, executeChat: () => { entered.resolve(); return response.promise; } } as Runtime, embeddings, logger, () => now);
  const running = consolidator.run('manual');
  await entered.promise;
  await store.forgetUser('onebot:201');
  response.resolve({ text: JSON.stringify({ profile: '测试用户喜欢演出。' }) });
  expect((await running).profiles).toBe(0);
  expect(await ctx.database.get(TABLES.episode, {})).toEqual([]);
  expect(await store.profiles([USER])).toEqual([expect.objectContaining({ profile: '', relationship: '', dirty: true })]);
  expect(await store.activeFacts(USER)).toHaveLength(1);
});

it('waits for a stopped extraction and prevents its late result from being committed', async () => {
  const { response } = await seed();
  const entered = deferred<void>();
  const delayed = deferred<typeof response>();
  let signal: AbortSignal | undefined;
  const worker = new MemoryExtractionWorker(ctx.database, config, {
    resolve, executeChat: (request) => { signal = request.signal; entered.resolve(); return delayed.promise; },
  } as Runtime, embeddings, logger, () => now);
  const running = worker.runOnce();
  await entered.promise;
  let stopped = false;
  const stopping = worker.stop().then(() => { stopped = true; });
  expect(signal!.aborted).toBe(true);
  await Promise.resolve();
  expect(stopped).toBe(false);
  delayed.resolve(response);
  await stopping; await running;
  expect(await store.activeFacts(USER)).toEqual([]);
  expect(await ctx.database.get(TABLES.episode, {})).toEqual([]);
  expect(await ctx.database.get(TABLES.segment, {})).toEqual([expect.objectContaining({ status: 'queued', attempts: 0, runToken: null })]);
});

it('waits for stopped profile generation without publishing its late result', async () => {
  await store.remember(access, { content: '用户喜欢演出', category: 'preference', sensitive: false, displayName: '测试用户' });
  const entered = deferred<void>();
  const delayed = deferred<{ text: string }>();
  const consolidator = new MemoryConsolidator(ctx.database, config, {
    resolve, executeChat: () => { entered.resolve(); return delayed.promise; },
  } as Runtime, embeddings, logger, () => now);
  const running = consolidator.run('manual');
  const rejected = expect(running).rejects.toThrow('memory consolidation stopped');
  await entered.promise;
  const stopping = consolidator.stop();
  delayed.resolve({ text: JSON.stringify({ profile: '测试用户喜欢演出。' }) });
  await stopping; await rejected;
  expect(await store.profiles([USER])).toEqual([expect.objectContaining({ profile: '', relationship: '', dirty: true })]);
  expect(await ctx.database.get(TABLES.maintenance, {})).toEqual([]);
});
