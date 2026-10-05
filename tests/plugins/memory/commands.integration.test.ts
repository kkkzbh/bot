import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Context } from 'koishi';
import type { MemorySensitivity } from '../../../src/types/memory.js';
import { renderMemoryCardHtml, type MemoryCardView } from '../../../src/plugins/memory/card.js';
import { registerMemoryCommands } from '../../../src/plugins/memory/commands.js';
import { EmbeddingClient, toVectorBuffer } from '../../../src/plugins/memory/embedding-client.js';
import { ensureMemoryTables, TABLES } from '../../../src/plugins/memory/schema.js';
import { MemoryStore } from '../../../src/plugins/memory/store.js';
import { installFeatureHistory } from '../../support/feature-history-fixture.js';
import { commandHandler } from '../../support/koishi-command-fixture.js';

vi.mock('koishi', async () => (await import('node:module')).createRequire(import.meta.url)('koishi'));

const require = createRequire(import.meta.url);
const { Context: KoishiContext, h } = require('koishi') as typeof import('koishi');
const sqlite = require('@koishijs/plugin-database-sqlite').default;
const ME = 'onebot:200';
const renderCard = vi.fn(async (_view: MemoryCardView) => h.image(Buffer.from('card'), 'image/png'));
let directory: string;
let ctx: Context;
let store: MemoryStore;
let native: Awaited<ReturnType<typeof installFeatureHistory>>;
let sequence = 0;
let handle: ReturnType<typeof commandHandler>;

async function fact(content: string, sensitivity: MemorySensitivity) {
  return ctx.database.create(TABLES.fact, {
    userKey: ME, content, category: 'preference', importance: 3, sensitivity, origin: 'self_statement',
    sourceConversationKey: 'onebot:300:group:100', sourceMessageIds: [], validFrom: 1, invalidAt: null, invalidReason: null,
    supersededBy: null, embedding: toVectorBuffer(new Float32Array([1])), embeddingModel: 'test', recallCount: 0,
    lastRecalledAt: null, createdAt: 1, updatedAt: 1,
  });
}

/** Sends one message and returns what the bot replied. */
async function say(content: string, direct = false): Promise<string> {
  const send = vi.fn(async (_content: unknown) => ['receipt']);
  await handle({
    platform: 'onebot', selfId: '300', messageId: String(++sequence), username: '小雨', bot: { selfId: '300' }, userId: '200', isDirect: direct,
    channelId: direct ? 'private:200' : '100', guildId: direct ? undefined : '100',
    content, stripped: { content, atSelf: !direct }, send,
  });
  return send.mock.calls.map((call) => String(call[0])).join('\n');
}

beforeEach(async () => {
  await mkdir('.runtime/tmp', { recursive: true });
  directory = await mkdtemp(join(process.cwd(), '.runtime/tmp/memory-commands-'));
  ctx = new KoishiContext();
  ctx.plugin(sqlite, { path: join(directory, 'memory.db') });
  ensureMemoryTables(ctx);
  await ctx.start();
  await ctx.model.prepared();
  native = await installFeatureHistory(ctx);
  const embeddings = new EmbeddingClient({ baseUrl: '', apiKey: '', model: 'test' });
  store = new MemoryStore(ctx.database, embeddings, embeddings);
  renderCard.mockClear();
  registerMemoryCommands(ctx, store, renderCard);
  handle = commandHandler(ctx);
});

afterEach(async () => {
  await ctx.stop();
  await rm(directory, { recursive: true, force: true });
});

it.each([false, true])('renders only the owner’s visible facts and profile, privateOpen=%s', async (privateOpen) => {
  const open = await fact('喜欢吃辣', 'open');
  const secret = await fact('胃不好', 'sensitive');
  const privateFact = await fact('正在找新工作', 'private');
  const other = await fact('其他人的记忆', 'open');
  await ctx.database.set(TABLES.fact, { id: other.id }, { userKey: 'onebot:999' });
  await ctx.database.create(TABLES.profile, {
    userKey: ME, displayName: '小雨', profile: '喜欢烹饪', relationship: '最近一起聊过面试', dirty: false, updatedAt: 1,
  });
  await store.setPrivateOpen(ME, privateOpen);

  expect(await say('记忆')).toContain('<img');
  const group = renderCard.mock.calls.at(-1)![0];
  expect(group).toMatchObject({ profile: '喜欢烹饪', relationship: '', visibleCount: 1, hiddenCount: 2, privateOpen });
  expect(group.facts).toEqual([{ id: open.id, content: '喜欢吃辣', sensitivity: 'open' }]);
  const groupHtml = renderMemoryCardHtml(group);
  expect(groupHtml).toContain('另有 2 条私聊或敏感记忆');
  const groupHistory = JSON.stringify(await native.history());
  expect(groupHistory).toContain('喜欢吃辣');
  expect(groupHistory).toContain('recipient=200');
  for (const hidden of ['胃不好', '正在找新工作', '其他人的记忆', '面试']) {
    expect(groupHtml).not.toContain(hidden);
    expect(groupHistory).not.toContain(hidden);
  }

  expect(await say('记忆', true)).toContain('<img');
  const direct = renderCard.mock.calls.at(-1)![0];
  expect(direct).toMatchObject({ relationship: '最近一起聊过面试', visibleCount: 3, hiddenCount: 0 });
  expect(direct.facts.map((item) => item.id)).toEqual([privateFact.id, secret.id, open.id]);
  const privateHistory = JSON.stringify(await native.history('private'));
  for (const visible of ['胃不好', '正在找新工作', '面试']) expect(privateHistory).toContain(visible);
});

it('shows an empty card and preserves a profile or relationship with no active facts', async () => {
  expect(await say('记忆')).toMatch(/^<img[^>]+\/>$/u);
  const messages = await native.history();
  expect(messages).toHaveLength(2);
  expect(messages[1].content).toContain('尚未形成画像');
  expect(messages[1].content).toContain('还没有记住关于你的事情');
  expect(messages[1].content).toContain('recipient=200');
  expect(renderMemoryCardHtml(renderCard.mock.calls.at(-1)![0])).toContain('还没有记住关于你的事情');
  await ctx.database.create(TABLES.profile, {
    userKey: ME, displayName: '小雨', profile: '爱听音乐', relationship: '一起讨论了演出', dirty: false, updatedAt: 1,
  });
  await say('记忆', true);
  expect(renderCard.mock.calls.at(-1)![0]).toMatchObject({ profile: '爱听音乐', relationship: '一起讨论了演出', facts: [] });
});

it('paginates visible facts in a stable order and reports invalid pages', async () => {
  for (let i = 1; i <= 9; i++) await fact(`公开事实 ${i}`, 'open');
  for (let i = 1; i <= 10; i++) await fact(`私聊事实 ${i}`, 'private');
  await say('记忆');
  const first = renderCard.mock.calls.at(-1)![0];
  expect(first).toMatchObject({ visibleCount: 9, hiddenCount: 10, page: 1, pages: 2 });
  expect(first.facts.map((item) => item.content)).toEqual(Array.from({ length: 8 }, (_, i) => `公开事实 ${9 - i}`));
  await say('记忆 2');
  expect(renderCard.mock.calls.at(-1)![0].facts.map((item) => item.content)).toEqual(['公开事实 1']);
  for (const page of ['0', '3', '99999999999999999999']) {
    expect(await say(`记忆 ${page}`)).toContain('记忆共 2 页');
  }
  expect(renderCard).toHaveBeenCalledTimes(2);
});

it('renders user-controlled markup as text', async () => {
  await fact('<img src="https://example.com/private"> & <script>alert(1)</script>', 'open');
  await say('记忆');
  const html = renderMemoryCardHtml({ ...renderCard.mock.calls.at(-1)![0], displayName: '<b>小雨</b>' });
  expect(html).toContain('&lt;b&gt;小雨&lt;/b&gt;');
  expect(html).toContain('&lt;img src=&quot;https://example.com/private&quot;&gt;');
  expect(html).not.toContain('<script>');
  expect(html).not.toContain('<img');
});

it('opens and closes the private chat for group use', async () => {
  expect(await say('记忆 开放私聊')).toContain('可以用上私聊里聊过的内容');
  expect((await store.access({ conversationKey: '', isDirect: false, requesterKey: ME })).privateOpen).toBe(true);
  await say('记忆 关闭私聊');
  expect((await store.access({ conversationKey: '', isDirect: false, requesterKey: ME })).privateOpen).toBe(false);
});

it('forgets one fact by number and everything only after confirmation', async () => {
  const open = await fact('用户喜欢吃辣', 'open');
  expect(await say(`忘记 F${open.id + 99}`)).toContain('没有找到属于你的');
  expect(await say(`忘记 ${open.id}`)).toBe(`已忘记 F${open.id}。`);

  await fact('用户养猫', 'open');
  expect(await say('忘掉我 确认')).toContain('确认请在 5 分钟内发送');
  expect(await store.activeFacts(ME)).toHaveLength(1);
  expect(await say('忘掉我')).toContain('无法恢复');
  expect(await say('忘掉我 确认')).toBe('已删除关于你的 2 条记忆、0 段对话摘要和 0 条聊天原文。');
  expect(await ctx.database.get(TABLES.fact, {})).toEqual([]);
});
