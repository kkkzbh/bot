import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Context, Session } from 'koishi';
import { MemoryMessageLog } from '../../../src/plugins/memory/message-log.js';
import { ensureMemoryTables, TABLES } from '../../../src/plugins/memory/schema.js';

vi.mock('koishi', async () => (await import('node:module')).createRequire(import.meta.url)('koishi'));

const require = createRequire(import.meta.url);
const { Context: KoishiContext, h } = require('koishi') as typeof import('koishi');
const sqlite = require('@koishijs/plugin-database-sqlite').default;
const DAY = 24 * 60 * 60 * 1000;
let directory: string;
let ctx: Context;
let now: number;
let log: MemoryMessageLog;

function groupMessage(messageId: string, content: string, changes: Record<string, unknown> = {}): Session {
  return {
    platform: 'onebot', bot: { selfId: '300' }, guildId: '100', channelId: '100', isDirect: false,
    messageId, userId: '200', username: '小王', content, elements: h.parse(content), ...changes,
  } as unknown as Session;
}

function privateMessage(messageId: string, content: string): Session {
  return groupMessage(messageId, content, { guildId: undefined, channelId: 'private:200', isDirect: true });
}

beforeEach(async () => {
  await mkdir('.runtime/tmp', { recursive: true });
  directory = await mkdtemp(join(process.cwd(), '.runtime/tmp/memory-log-'));
  ctx = new KoishiContext();
  ctx.plugin(sqlite, { path: join(directory, 'memory.db') });
  ensureMemoryTables(ctx);
  await ctx.start();
  await ctx.model.prepared();
  now = 1_800_000_000_000;
  log = new MemoryMessageLog(ctx.database, { retentionDays: 30 }, () => now);
});

afterEach(async () => {
  await ctx.stop();
  await rm(directory, { recursive: true, force: true });
});

it('records group and private messages once per conversation with source sensitivity', async () => {
  await Promise.all([
    log.captureIncoming(groupMessage('m1', '下周三考高数')),
    log.captureIncoming(groupMessage('m1', '下周三考高数')),
  ]);
  await log.captureIncoming(groupMessage('m1', '另一个群的同号消息', { guildId: '101', channelId: '101' }));
  await log.captureIncoming(privateMessage('p1', '我最近压力有点大'));
  await log.captureIncoming(groupMessage('img', '<img src="https://example.test/a.png" alt="截图"/>'));

  const rows = await ctx.database.get(TABLES.message, {}, { sort: { id: 'asc' } });
  expect(rows.map(({ conversationKey, platformMessageId, senderKey, senderName, fromBot, isDirect, text, sensitivity }) =>
    ({ conversationKey, platformMessageId, senderKey, senderName, fromBot, isDirect, text, sensitivity }))).toEqual([
    { conversationKey: 'onebot:300:group:100', platformMessageId: 'm1', senderKey: 'onebot:200', senderName: '小王', fromBot: false, isDirect: false, text: '下周三考高数', sensitivity: 'open' },
    { conversationKey: 'onebot:300:group:101', platformMessageId: 'm1', senderKey: 'onebot:200', senderName: '小王', fromBot: false, isDirect: false, text: '另一个群的同号消息', sensitivity: 'open' },
    { conversationKey: 'onebot:300:private:200', platformMessageId: 'p1', senderKey: 'onebot:200', senderName: '小王', fromBot: false, isDirect: true, text: '我最近压力有点大', sensitivity: 'private' },
    { conversationKey: 'onebot:300:group:100', platformMessageId: 'img', senderKey: 'onebot:200', senderName: '小王', fromBot: false, isDirect: false, text: '', sensitivity: 'open' },
  ]);
  expect(rows[3].media).toEqual([{ type: 'img', description: '截图' }]);
});

it.each([
  ['the bot echo of its own message', groupMessage('self', '机器人消息', { userId: '300' })],
  ['a console sandbox message', groupMessage('sandbox', '测试', { platform: 'sandbox:abc' })],
  ['an empty message', groupMessage('empty', '')],
])('skips %s', async (_case, session) => {
  expect(await log.captureIncoming(session)).toBe(false);
  expect(await ctx.database.get(TABLES.message, {})).toEqual([]);
});

it('attributes a delivered reply to every speaker it answered, once per run', async () => {
  const event = { runId: 'r1', conversationKey: 'onebot:300:group:100', speakerIds: ['200', '201', '200'], text: '周三考试加油', deliveredAt: now };
  expect(await log.captureReply(event)).toBe(true);
  expect(await log.captureReply(event)).toBe(false);
  await log.captureReply({ ...event, runId: 'r2', conversationKey: 'onebot:300:private:200', speakerIds: ['200'], text: '私聊回复' });

  const rows = await ctx.database.get(TABLES.message, {}, { sort: { id: 'asc' } });
  expect(rows.map(({ platformMessageId, senderKey, fromBot, replyToUserKeys, isDirect, sensitivity, at }) =>
    ({ platformMessageId, senderKey, fromBot, replyToUserKeys, isDirect, sensitivity, at }))).toEqual([
    { platformMessageId: 'reply:r1', senderKey: 'onebot:300', fromBot: true, replyToUserKeys: ['onebot:200', 'onebot:201'], isDirect: false, sensitivity: 'open', at: now },
    { platformMessageId: 'reply:r2', senderKey: 'onebot:300', fromBot: true, replyToUserKeys: ['onebot:200'], isDirect: true, sensitivity: 'private', at: now },
  ]);
});

it('purges only messages older than the retention window', async () => {
  await log.captureIncoming(groupMessage('old', '一个月前'));
  now += 30 * DAY - 1;
  await log.captureIncoming(groupMessage('recent', '昨天'));
  now += 2;

  expect(await log.purgeExpired()).toBe(1);
  expect((await ctx.database.get(TABLES.message, {})).map(row => row.platformMessageId)).toEqual(['recent']);
});

it('drops only the retired Memory Ledger V3 tables', async () => {
  const { dropRetiredMemoryTables } = await import('../../../src/plugins/memory/retired-tables.js');
  const driver = (ctx.database as unknown as { getDriver(table: string): { _run(sql: string): void; _all(sql: string): Array<{ name: string }> } }).getDriver(TABLES.message);
  driver._run('CREATE TABLE memory_v3_event (id INTEGER)');
  driver._run('CREATE TABLE memory_v3_lexical_term (id INTEGER)');
  driver._run('CREATE TABLE memory_v3x (id INTEGER)');

  expect(dropRetiredMemoryTables(ctx.database).sort()).toEqual(['memory_v3_event', 'memory_v3_lexical_term']);
  const remaining = driver._all("SELECT name FROM sqlite_master WHERE type = 'table'").map(row => row.name);
  expect(remaining.filter(name => name.startsWith('memory_v3'))).toEqual(['memory_v3x']);
  expect(remaining).toContain('memory_message');
  expect(dropRetiredMemoryTables(ctx.database)).toEqual([]);
});
