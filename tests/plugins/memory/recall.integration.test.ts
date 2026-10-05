import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Context, Session } from 'koishi';
import type { MemoryFact, MemorySensitivity } from '../../../src/types/memory.js';
import { memoryVisibility, type MemoryAccess } from '../../../src/plugins/memory/access.js';
import { recallForTurn } from '../../../src/plugins/memory/context.js';
import { EmbeddingClient, toVectorBuffer } from '../../../src/plugins/memory/embedding-client.js';
import { ensureMemoryTables, TABLES } from '../../../src/plugins/memory/schema.js';
import { MemoryStore } from '../../../src/plugins/memory/store.js';
import { createMemoryTools } from '../../../src/plugins/memory/tools.js';

vi.mock('koishi', async () => (await import('node:module')).createRequire(import.meta.url)('koishi'));

const require = createRequire(import.meta.url);
const { Context: KoishiContext, h } = require('koishi') as typeof import('koishi');
const sqlite = require('@koishijs/plugin-database-sqlite').default;
const NOW = new Date(2026, 8, 27, 10, 0, 0).getTime();
const DAY = 24 * 60 * 60 * 1000;
const GROUP = 'onebot:300:group:100';
const OTHER_GROUP = 'onebot:300:group:101';
const PRIVATE = 'onebot:300:private:200';
const ME = 'onebot:200';
const FRIEND = 'onebot:201';
let directory: string;
let ctx: Context;
let store: MemoryStore;
let embeddingFetch: ReturnType<typeof vi.fn>;

/** One axis per topic keyword, so similarity follows the topic. */
function vectorFor(text: string): number[] {
  const axes = ['辣', '考研', '猫', '香菜'].map((keyword) => (text.includes(keyword) ? 1 : 0));
  const vector = axes.some(Boolean) ? [...axes, 0] : [0, 0, 0, 0, 1];
  const norm = Math.hypot(...vector);
  return vector.map((value) => value / norm);
}

function embeddings(timeoutMs?: number) {
  return new EmbeddingClient({ baseUrl: 'http://embedding.test', apiKey: 'key', model: 'test-embedding', timeoutMs, fetch: embeddingFetch as unknown as typeof fetch });
}

async function fact(userKey: string, content: string, sensitivity: MemorySensitivity, source: string, changes: Partial<MemoryFact> = {}) {
  return ctx.database.create(TABLES.fact, {
    userKey, content, category: 'preference', importance: 3, sensitivity, origin: 'self_statement',
    sourceConversationKey: source, sourceMessageIds: [], validFrom: NOW - DAY, invalidAt: null, invalidReason: null,
    supersededBy: null, embedding: toVectorBuffer(Float32Array.from(vectorFor(content))), embeddingModel: 'test-embedding',
    recallCount: 0, lastRecalledAt: null, createdAt: NOW - DAY, updatedAt: NOW - DAY, ...changes,
  });
}

async function message(conversationKey: string, senderKey: string, text: string, changes: Record<string, unknown> = {}) {
  return ctx.database.create(TABLES.message, {
    conversationKey, isDirect: conversationKey.includes(':private:'), platformMessageId: `${Math.random()}`, senderKey, senderName: senderKey.slice(7),
    fromBot: false, replyToUserKeys: [], at: NOW - DAY, text, media: [], sensitivity: conversationKey.includes(':private:') ? 'private' : 'open',
    segmentId: null, ...changes,
  });
}

function access(changes: Partial<MemoryAccess> = {}): MemoryAccess {
  return { conversationKey: GROUP, isDirect: false, requesterKey: ME, privateOpen: false, ...changes };
}

function session(content: string, changes: Record<string, unknown> = {}): Session {
  return {
    platform: 'onebot', bot: { selfId: '300' }, guildId: '100', channelId: '100', isDirect: false,
    messageId: 'm', userId: '200', username: '小王', content, elements: h.parse(content), ...changes,
  } as unknown as Session;
}

beforeEach(async () => {
  await mkdir('.runtime/tmp', { recursive: true });
  directory = await mkdtemp(join(process.cwd(), '.runtime/tmp/memory-recall-'));
  ctx = new KoishiContext();
  ctx.plugin(sqlite, { path: join(directory, 'memory.db') });
  ensureMemoryTables(ctx);
  await ctx.start();
  await ctx.model.prepared();
  embeddingFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const { input } = JSON.parse(String(init!.body)) as { input: string[] };
    return new Response(JSON.stringify({ data: input.map((text, index) => ({ index, embedding: vectorFor(text) })) }), { status: 200 });
  });
  store = new MemoryStore(ctx.database, embeddings(1500), embeddings(), () => NOW);
});

afterEach(async () => {
  await ctx.stop();
  await rm(directory, { recursive: true, force: true });
});

it.each([
  ['anything said in this conversation', { sensitivity: 'sensitive', conversationKey: GROUP, ownerKeys: [FRIEND] }, {}, 'content'],
  ['open items from elsewhere', { sensitivity: 'open', conversationKey: OTHER_GROUP, ownerKeys: [FRIEND] }, {}, 'content'],
  ['someone else\'s private items', { sensitivity: 'private', conversationKey: 'onebot:300:private:201', ownerKeys: [FRIEND] }, {}, 'hidden'],
  ['own private items in a group', { sensitivity: 'private', conversationKey: PRIVATE, ownerKeys: [ME] }, {}, 'withheld'],
  ['own private items in a group after opening', { sensitivity: 'private', conversationKey: PRIVATE, ownerKeys: [ME] }, { privateOpen: true }, 'content'],
  ['own sensitive items in a group even after opening', { sensitivity: 'sensitive', conversationKey: PRIVATE, ownerKeys: [ME] }, { privateOpen: true }, 'withheld'],
  ['own sensitive items in private chat', { sensitivity: 'sensitive', conversationKey: OTHER_GROUP, ownerKeys: [ME] }, { conversationKey: PRIVATE, isDirect: true }, 'content'],
] as const)('shows %s as %s', (_case, item, changes, expected) => {
  expect(memoryVisibility(item, access(changes))).toBe(expected);
});

it('injects each participant\'s top facts, withholding private ones in groups, and a relevant episode', async () => {
  const spicy = await fact(ME, '用户喜欢吃辣', 'open', OTHER_GROUP);
  await fact(ME, '用户在准备考研复试', 'private', PRIVATE);
  await fact(ME, '用户胃不好', 'sensitive', PRIVATE);
  const cat = await fact(FRIEND, '用户养了一只猫', 'open', GROUP);
  await fact(FRIEND, '用户最近失恋了', 'private', 'onebot:300:private:201');
  await fact(ME, '用户以前爱吃香菜', 'open', GROUP, { invalidAt: NOW - 1, invalidReason: 'superseded' });
  const episode = await ctx.database.create(TABLES.episode, {
    conversationKey: OTHER_GROUP, segmentId: 1, participants: [ME], startAt: NOW - DAY, endAt: NOW - DAY,
    summary: '小王说自己最近在吃辣方面很挑剔', keyMessageIds: [], sensitivity: 'open',
    embedding: toVectorBuffer(Float32Array.from(vectorFor('辣'))), embeddingModel: 'test-embedding', createdAt: NOW,
  });
  await ctx.database.create(TABLES.episodeParticipant, { episodeId: episode.id, userKey: ME });
  await ctx.database.upsert(TABLES.profile, [{ userKey: ME, displayName: '小王', profile: '大三学生', dirty: false, updatedAt: NOW }]);

  const { context, factIds } = await recallForTurn(store, session('<at id="201"/> 晚上一起吃辣的吗'), '晚上一起吃辣的吗', { warn: vi.fn() });

  expect(context!.people).toEqual([
    { speaker_id: '200', name: '小王', profile: '大三学生', facts: [{ id: `F${spicy.id}`, content: '用户喜欢吃辣', since: '2026-09-26' }], withheld: 2 },
    { speaker_id: '201', name: '', facts: [{ id: `F${cat.id}`, content: '用户养了一只猫', since: '2026-09-26' }], withheld: 0 },
  ]);
  expect(context!.episode).toEqual({ summary: '小王说自己最近在吃辣方面很挑剔', date: '2026-09-26', where: '群 101' });
  expect(factIds.sort()).toEqual([spicy.id, cat.id].sort());
});

it('falls back to lexical ranking when the embedding service fails and logs why', async () => {
  const spicy = await fact(ME, '用户喜欢吃辣', 'open', GROUP);
  embeddingFetch.mockResolvedValueOnce(new Response('down', { status: 503 }));
  const warn = vi.fn();

  const { context } = await recallForTurn(store, session('吃辣吗'), '吃辣吗', { warn });

  expect(context!.people[0]!.facts.map((entry) => entry.id)).toEqual([`F${spicy.id}`]);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('lexical ranking only'), GROUP, 'embedding service returned HTTP 503');
});

it('searches raw messages of this conversation and only the requester\'s own trail elsewhere', async () => {
  await message(GROUP, FRIEND, '链接是 https://example.test/a');
  await message(OTHER_GROUP, FRIEND, '别的群里的链接 https://example.test/b');
  await message(OTHER_GROUP, ME, '我在别的群发的链接 https://example.test/c');
  await message(OTHER_GROUP, 'onebot:300', '给小王的链接 https://example.test/d', { fromBot: true, replyToUserKeys: [ME] });
  await message(OTHER_GROUP, 'onebot:300', '给别人的链接 https://example.test/e', { fromBot: true, replyToUserKeys: [FRIEND] });
  const segment = await ctx.database.create(TABLES.segment, {
    conversationKey: PRIVATE, status: 'open', trigger: null, tokenCount: 0, messageCount: 0, firstAt: NOW, lastAt: NOW,
    closedAt: null, runAfter: null, processedAt: null, attempts: 0, outcome: null, lastError: null,
  });
  await message(PRIVATE, ME, '私聊里的链接 https://example.test/f', { segmentId: segment.id });
  await message(GROUP, ME, '三十天前的链接 https://example.test/g', { at: NOW - 31 * DAY });

  const texts = async (changes: Partial<MemoryAccess>) => (await store.searchLog(access(changes), { query: '链接', days: 30, limit: 20 }))
    .map((hit) => ({ text: hit.item.text.split(' ')[0], visibility: hit.visibility, unreviewed: hit.unreviewed }))
    .sort((a, b) => a.text.localeCompare(b.text));

  expect(await texts({})).toEqual([
    { text: '给小王的链接', visibility: 'content', unreviewed: false },
    { text: '链接是', visibility: 'content', unreviewed: false },
    { text: '私聊里的链接', visibility: 'withheld', unreviewed: false },
    { text: '我在别的群发的链接', visibility: 'content', unreviewed: false },
  ].sort((a, b) => a.text.localeCompare(b.text)));
  expect((await texts({ privateOpen: true })).find((hit) => hit.text === '私聊里的链接')).toEqual({ text: '私聊里的链接', visibility: 'content', unreviewed: true });
  expect((await store.searchLog(access(), { speakerKey: FRIEND, days: 30, limit: 20 })).map((hit) => hit.item.conversationKey)).toEqual([GROUP]);
});

it('remembers, replaces near-duplicates, forgets only the requester\'s facts and forgets a user entirely', async () => {
  const tools = createMemoryTools(store);
  const config = (content: string) => ({ configurable: { session: session(content) } });
  const first = JSON.parse(await tools.memory_remember.create().invoke({ content: '用户不吃香菜', category: 'preference', sensitive: false }, config('记住我不吃香菜')));
  const second = JSON.parse(await tools.memory_remember.create().invoke({ content: '用户完全不吃香菜', category: 'preference', sensitive: false }, config('记住')));
  expect(second).toEqual({ status: 'remembered', id: expect.stringMatching(/^F\d+$/), replaced: first.id });
  expect((await store.activeFacts(ME)).map((row) => [row.content, row.origin, row.sensitivity])).toEqual([['用户完全不吃香菜', 'agent_tool', 'open']]);

  const friends = await fact(FRIEND, '用户养了一只猫', 'open', GROUP);
  expect(JSON.parse(await tools.memory_forget.create().invoke({ fact_id: `F${friends.id}` }, config('忘掉')))).toEqual({ status: 'not_found_or_not_yours' });
  expect(JSON.parse(await tools.memory_forget.create().invoke({ fact_id: second.id }, config('忘掉')))).toEqual({ status: 'forgotten' });
  expect(await store.activeFacts(ME)).toEqual([]);

  await fact(ME, '用户喜欢吃辣', 'open', GROUP);
  const episode = await ctx.database.create(TABLES.episode, {
    conversationKey: GROUP, segmentId: 1, participants: [ME, FRIEND], startAt: NOW, endAt: NOW, summary: '聊天', keyMessageIds: [],
    sensitivity: 'open', embedding: toVectorBuffer(Float32Array.from(vectorFor('x'))), embeddingModel: 'test-embedding', createdAt: NOW,
  });
  await ctx.database.create(TABLES.episodeParticipant, { episodeId: episode.id, userKey: ME });
  await ctx.database.create(TABLES.episodeParticipant, { episodeId: episode.id, userKey: FRIEND });
  await message(GROUP, ME, '我的话');
  await message(GROUP, FRIEND, '朋友的话');
  await message(GROUP, 'onebot:300', '只回小王', { fromBot: true, replyToUserKeys: [ME] });
  await message(GROUP, 'onebot:300', '回两个人', { fromBot: true, replyToUserKeys: [ME, FRIEND] });
  await store.setPrivateOpen(ME, true);

  expect(await store.forgetUser(ME)).toEqual({ facts: 3, episodes: 1, messages: 2 });
  expect(await ctx.database.get(TABLES.fact, { userKey: ME })).toEqual([]);
  expect(await ctx.database.get(TABLES.episode, {})).toEqual([]);
  expect(await ctx.database.get(TABLES.episodeParticipant, {})).toEqual([]);
  expect((await ctx.database.get(TABLES.message, {})).map((row) => row.text).sort()).toEqual(['朋友的话', '回两个人'].sort());
  expect(await ctx.database.get(TABLES.userSetting, {})).toEqual([]);
  expect(await store.activeFacts(FRIEND)).toHaveLength(1);
});

it('keeps relationship recall with its owner and private-chat dates behind owner opt-in', async () => {
  await ctx.database.upsert(TABLES.profile, [
    { userKey: ME, displayName: '小王', profile: '喜欢演出', relationship: 'bot 答应给小王检查海报', dirty: false, updatedAt: NOW },
    { userKey: FRIEND, displayName: '小林', profile: '喜欢读书', relationship: '小林的跨群对话', dirty: false, updatedAt: NOW },
  ]);
  await message(PRIVATE, ME, '最近的私聊');
  await message('onebot:300:private:201', FRIEND, '另一人的私聊', { at: NOW });
  const read = async (direct = false) => (await recallForTurn(store, session('<at id="201"/> 你好', direct
    ? { isDirect: true, guildId: undefined, channelId: 'private:200' } : {}), '你好', { warn: vi.fn() })).context!.people;
  let people = await read();
  expect(people[0]).toHaveProperty('relationship', 'bot 答应给小王检查海报');
  expect(people[0]).not.toHaveProperty('last_private_chat');
  expect(people[1]).not.toHaveProperty('relationship');
  expect(people[1]).not.toHaveProperty('last_private_chat');
  expect((await read(true))[0]).toHaveProperty('last_private_chat', '2026-09-26');
  await store.setPrivateOpen(ME, true);
  people = await read();
  expect(people[0]).toHaveProperty('last_private_chat', '2026-09-26');
  expect(people[1]).not.toHaveProperty('last_private_chat');
});
