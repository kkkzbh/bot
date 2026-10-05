import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Context, Session } from 'koishi';
import type { MemoryConfig } from '../../../src/types/memory.js';
import { MemoryMessageLog } from '../../../src/plugins/memory/message-log.js';
import { ensureMemoryTables, TABLES } from '../../../src/plugins/memory/schema.js';
import { MemorySegmenter, nextNightlyAt, segmentWindowTokens } from '../../../src/plugins/memory/segmenter.js';

vi.mock('koishi', async () => (await import('node:module')).createRequire(import.meta.url)('koishi'));

const require = createRequire(import.meta.url);
const { Context: KoishiContext, h } = require('koishi') as typeof import('koishi');
const sqlite = require('@koishijs/plugin-database-sqlite').default;
const DAY = 24 * 60 * 60 * 1000;
const START = new Date(2026, 8, 27, 10, 0, 0).getTime();
const config: MemoryConfig = {
  retentionDays: 30, groupAllowlist: ['100'], privateEnabled: true, dailyBudget: 2,
  windowMinTokens: 1000, windowMaxTokens: 4000, globalDailyLimit: 60, nightlyHour: 4, expiryDays: 28,
  requestTimeoutMs: 1000, consolidationIntervalDays: 7, maxActiveFacts: 300, embeddingBaseUrl: '', embeddingApiKey: '', embeddingModel: 'test',
};
let directory: string;
let ctx: Context;
let now: number;
let queued: number;
let log: MemoryMessageLog;
let sequence = 0;

function message(content: string, changes: Record<string, unknown> = {}): Session {
  return {
    platform: 'onebot', bot: { selfId: '300' }, guildId: '100', channelId: '100', isDirect: false,
    messageId: `m${++sequence}`, userId: '200', username: '小王', content, elements: h.parse(content), ...changes,
  } as unknown as Session;
}

/** 400 CJK characters estimate to 404 tokens. */
const LONG = '长'.repeat(400);

async function segments() {
  return ctx.database.get(TABLES.segment, {}, { sort: { id: 'asc' } });
}

beforeEach(async () => {
  await mkdir('.runtime/tmp', { recursive: true });
  directory = await mkdtemp(join(process.cwd(), '.runtime/tmp/memory-segmenter-'));
  ctx = new KoishiContext();
  ctx.plugin(sqlite, { path: join(directory, 'memory.db') });
  ensureMemoryTables(ctx);
  await ctx.start();
  await ctx.model.prepared();
  now = START;
  queued = 0;
  const segmenter = new MemorySegmenter(ctx.database, config, () => now, () => { queued++; });
  log = new MemoryMessageLog(ctx.database, config, () => now, (stored) => segmenter.attach(stored));
});

afterEach(async () => {
  await ctx.stop();
  await rm(directory, { recursive: true, force: true });
});

it('segments only allowlisted groups and enabled private chats', async () => {
  await log.captureIncoming(message('白名单群'));
  await log.captureIncoming(message('其他群', { guildId: '101', channelId: '101' }));
  await log.captureIncoming(message('私聊', { guildId: undefined, channelId: 'private:200', isDirect: true }));

  const rows = await ctx.database.get(TABLES.message, {}, { sort: { id: 'asc' } });
  const open = await segments();
  expect(open.map(({ conversationKey, status, messageCount }) => ({ conversationKey, status, messageCount }))).toEqual([
    { conversationKey: 'onebot:300:group:100', status: 'open', messageCount: 1 },
    { conversationKey: 'onebot:300:private:200', status: 'open', messageCount: 1 },
  ]);
  expect(rows.map((row) => row.segmentId)).toEqual([open[0]!.id, null, open[1]!.id]);
});

it('queues a segment once it reaches the window and starts the next one', async () => {
  for (let i = 0; i < 2; i++) await log.captureIncoming(message(LONG));
  expect((await segments())[0]).toMatchObject({ status: 'open', tokenCount: 808 });

  // A quiet day keeps the window at its 1000-token floor.
  await log.captureIncoming(message(LONG));
  await log.captureIncoming(message('下一段'));

  const [first, second] = await segments();
  expect(first).toMatchObject({ status: 'queued', trigger: 'window', messageCount: 3, tokenCount: 1212, closedAt: START, runAfter: START });
  expect(second).toMatchObject({ status: 'open', messageCount: 1 });
  expect(queued).toBe(1);
});

it('defers window segments past the daily budget to the nightly run', async () => {
  for (let i = 0; i < 10; i++) await log.captureIncoming(message(LONG));

  expect((await segments()).map(({ status, runAfter }) => ({ status, runAfter }))).toEqual([
    { status: 'queued', runAfter: START },
    { status: 'queued', runAfter: START },
    { status: 'queued', runAfter: nextNightlyAt(START, 4) },
    { status: 'open', runAfter: null },
  ]);
});

it('sizes the window from the last day of messages within its bounds', () => {
  expect(segmentWindowTokens(500, config)).toBe(1000);
  expect(segmentWindowTokens(5000, config)).toBe(2500);
  expect(segmentWindowTokens(50000, config)).toBe(4000);
  expect(nextNightlyAt(new Date(2026, 8, 27, 3, 59).getTime(), 4)).toBe(new Date(2026, 8, 27, 4, 0).getTime());
  expect(nextNightlyAt(new Date(2026, 8, 27, 4, 0).getTime(), 4)).toBe(new Date(2026, 8, 28, 4, 0).getTime());
});

it('queues an open segment before its oldest message reaches raw message expiry', async () => {
  const segmenter = new MemorySegmenter(ctx.database, config, () => now, () => { queued++; });
  await log.captureIncoming(message('一个月前的话'));
  now = START + 28 * DAY - 1;
  expect(await segmenter.closeExpired()).toBe(0);
  now = START + 28 * DAY + 1;

  expect(await segmenter.closeExpired()).toBe(1);
  expect((await segments())[0]).toMatchObject({ status: 'queued', trigger: 'expiry', runAfter: now });
});
