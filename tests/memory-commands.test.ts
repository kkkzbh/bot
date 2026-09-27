import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Context } from 'koishi';
import type { MemorySensitivity } from '../src/types/memory.js';
import { registerMemoryCommands } from '../src/plugins/memory/commands.js';
import { EmbeddingClient, toVectorBuffer } from '../src/plugins/memory/embedding-client.js';
import { ensureMemoryTables, TABLES } from '../src/plugins/memory/schema.js';
import { MemoryStore } from '../src/plugins/memory/store.js';
import { commandHandler } from './koishi-command-fixture.js';

vi.mock('koishi', async () => (await import('node:module')).createRequire(import.meta.url)('koishi'));

const require = createRequire(import.meta.url);
const { Context: KoishiContext } = require('koishi') as typeof import('koishi');
const sqlite = require('@koishijs/plugin-database-sqlite').default;
const ME = 'onebot:200';
let directory: string;
let ctx: Context;
let store: MemoryStore;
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
  const send = vi.fn();
  await handle({
    platform: 'onebot', bot: { selfId: '300' }, userId: '200', isDirect: direct,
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
  const embeddings = new EmbeddingClient({ baseUrl: '', apiKey: '', model: 'test' });
  store = new MemoryStore(ctx.database, embeddings, embeddings);
  registerMemoryCommands(ctx, store);
  handle = commandHandler(ctx);
});

afterEach(async () => {
  await ctx.stop();
  await rm(directory, { recursive: true, force: true });
});

it('lists open facts in groups and everything in private chat', async () => {
  expect(await say('记忆')).toBe('我还没有记住关于你的事情。');
  const open = await fact('用户喜欢吃辣', 'open');
  const secret = await fact('用户胃不好', 'sensitive');

  const group = await say('记忆');
  expect(group).toContain(`F${open.id} 用户喜欢吃辣`);
  expect(group).not.toContain('胃不好');
  expect(group).toContain('另有 1 条来自私聊或属于敏感内容，只在私聊里显示。');
  expect(await say('记忆', true)).toContain(`F${secret.id} 用户胃不好（敏感）`);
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
