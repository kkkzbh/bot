import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Context, Session } from 'koishi';
import type { ModelRuntimeClient } from '../../../src/plugins/model-config/runtime-client.js';
import type { GroupSummaryConfig, GroupSummaryScope } from '../../../src/types/group-summary.js';
import { GroupSummaryService } from '../../../src/plugins/group-summary/service.js';
import { ensureGroupSummaryTables, TABLES } from '../../../src/plugins/group-summary/schema.js';
import { apply, Config } from '../../../src/plugins/group-summary/index.js';
import { createSummaryWindow, splitTranscript } from '../../../src/plugins/group-summary/window.js';
import { installFeatureHistory } from '../../support/feature-history-fixture.js';
import { FeatureCommands } from '../../../src/plugins/shared/feature-commands.js';
import { commandHandler } from '../../support/koishi-command-fixture.js';

vi.mock('koishi', async () => (await import('node:module')).createRequire(import.meta.url)('koishi'));

const require = createRequire(import.meta.url);
const { Context: KoishiContext, h } = require('koishi') as typeof import('koishi');
const sqlite = require('@koishijs/plugin-database-sqlite').default;
const scope: GroupSummaryScope = { platform: 'onebot', botSelfId: '300', groupId: '100' };
const config: GroupSummaryConfig = Config({} as GroupSummaryConfig);
let directory: string;
let ctx: Context;
let service: GroupSummaryService;
let executeChat: Mock<ModelRuntimeClient['executeChat']>;
let runtime: Pick<ModelRuntimeClient, 'resolve' | 'executeChat'>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function session(messageId: string, content = '明天下午三点在图书馆讨论项目', changes: Record<string, unknown> = {}): Session {
  return {
    platform: 'onebot', selfId: '300', bot: { selfId: '300' }, guildId: '100', channelId: '100', isDirect: false,
    messageId, userId: '200', username: '小明', content, stripped: { content },
    elements: h.parse(content), send: vi.fn(async () => ['receipt']), ...changes,
  } as unknown as Session;
}

async function openDatabase(): Promise<void> {
  ctx = new KoishiContext();
  ctx.plugin(sqlite, { path: join(directory, 'summary.db') });
  ensureGroupSummaryTables(ctx);
  await ctx.start();
  await ctx.model.prepared();
}

beforeEach(async () => {
  await mkdir('.runtime/tmp', { recursive: true });
  directory = await mkdtemp(join(process.cwd(), '.runtime/tmp/group-summary-'));
  await openDatabase();
  await installFeatureHistory(ctx);
  executeChat = vi.fn<ModelRuntimeClient['executeChat']>(async () => ({ text: JSON.stringify({ summary: '明天下午三点在图书馆讨论项目。' }) }));
  runtime = {
    resolve: () => ({ model: 'provider/chat', target: { model: { contextSize: 8192 } } }) as ReturnType<ModelRuntimeClient['resolve']>,
    executeChat,
  };
  service = new GroupSummaryService(ctx.database, runtime, config);
});
afterEach(async () => {
  service.dispose();
  vi.restoreAllMocks();
  await ctx.stop();
  await rm(directory, { recursive: true, force: true });
});

describe('group summary persistent message pool', () => {
  it('deduplicates concurrent captures and keeps bot/group scopes separate', async () => {
    await Promise.all([service.capture(session('same')), service.capture(session('same'))]);
    await service.capture(session('same', '另一个群', { guildId: '101' }));
    await service.capture(session('same', '另一个机器人', { bot: { selfId: '301' } }));
    expect(await service.capture(session('private', '私聊', { isDirect: true }))).toBe(false);
    expect(await service.capture(session('self', '机器人消息', { userId: '300' }))).toBe(false);
    expect((await service.status(scope)).messageCount).toBe(1);
    expect((await ctx.database.get(TABLES.message, {}))).toHaveLength(3);
  });

  it('retains only the configured number of recent pending messages', async () => {
    service = new GroupSummaryService(ctx.database, runtime, { ...config, maxMessages: 3 });
    for (let i = 0; i < 7; i++) await service.capture(session(String(i)));
    expect((await ctx.database.get(TABLES.message, scope)).map(row => row.platformMessageId)).toEqual(['4', '5', '6']);
  });

  it('sends group nicknames and each speaker’s message to the summary model', async () => {
    await service.capture(session('proposal', '我建议周五交初稿', { author: { nick: '小明同学', name: '明的账号' } }));
    await service.capture(session('response', '我负责校对', { userId: '201', username: '小红', author: { name: '小红' } }));
    await service.summarize(scope, async () => {});
    const transcript = String(executeChat.mock.calls[0][0].request.messages[1].content).split('新的聊天片段：\n')[1];
    const entries = transcript.split('\n\n').map(entry => {
      const [header, text] = entry.split('\n');
      const speaker = JSON.parse(header.slice('发言人：'.length));
      return { name: speaker.昵称, id: speaker.用户ID, text };
    });
    expect(entries).toEqual([
      { name: '小明同学', id: '200', text: '我建议周五交初稿' },
      { name: '小红', id: '201', text: '我负责校对' },
    ]);
  });

  it('splits all input into bounded requests, merges each result, then consumes the snapshot', async () => {
    const content = '甲乙丙丁😀"\\\n'.repeat(1800);
    await service.capture(session('long', h.escape(content), { author: { nick: '图书馆小明', name: '账号昵称' } }));
    const delivered = vi.fn(async () => { expect((await service.status(scope)).messageCount).toBe(1); });
    const result = await service.summarize(scope, delivered);
    expect(executeChat.mock.calls.length).toBeGreaterThan(2);
    const chunks = executeChat.mock.calls.map(([input]) => {
      expect(Buffer.byteLength(JSON.stringify(input.request)) + input.request.maxOutputTokens! + 1024).toBeLessThanOrEqual(8192);
      const chunk = String(input.request.messages[1].content).split('新的聊天片段：\n')[1];
      const [header, ...body] = chunk.split('\n');
      expect(header).toContain('图书馆小明');
      expect(header).toContain('200');
      return body.join('\n');
    });
    expect(chunks.join('')).toContain(content.trim());
    expect(executeChat.mock.calls[1][0].request.messages[1].content).toContain('此前分段摘要：\n明天下午');
    expect(delivered).toHaveBeenCalledOnce();
    expect(result.messageCount).toBe(1);
    expect((await service.status(scope)).messageCount).toBe(0);
    expect((await service.status(scope)).latest?.summary).toBe(result.summary);
    await expect(service.summarize(scope, delivered)).rejects.toThrow('暂时为空');
  });

  it('rejects duplicate runs and leaves arrivals during generation for the next command', async () => {
    await service.capture(session('before'));
    const gate = deferred<{ text: string }>();
    executeChat.mockImplementationOnce(() => gate.promise);
    const run = service.summarize(scope, async () => {});
    await vi.waitFor(() => expect(executeChat).toHaveBeenCalledOnce());
    await expect(service.summarize(scope, async () => {})).rejects.toThrow('正在总结');
    await service.capture(session('during', '新的话题'));
    gate.resolve({ text: JSON.stringify({ summary: '旧话题的结论。' }) });
    await run;
    expect((await ctx.database.get(TABLES.message, scope)).map(row => row.platformMessageId)).toEqual(['during']);
    await service.summarize(scope, async () => {});
    expect(executeChat.mock.calls[1][0].request.messages[1].content).toContain('此前分段摘要：\n暂无');
  });

  it.each(['provider', 'invalid_output', 'delivery'])('keeps messages when %s fails and permits retry', async failure => {
    await service.capture(session('retry'));
    if (failure === 'provider') executeChat.mockRejectedValueOnce(new Error('upstream HTTP 503 token=secret-value'));
    if (failure === 'invalid_output') executeChat.mockResolvedValueOnce({ text: '{}' });
    await expect(service.summarize(scope, async () => {
      if (failure === 'delivery') throw new Error('OneBot unavailable');
    })).rejects.toThrow();
    const status = await service.status(scope);
    expect(status.messageCount).toBe(1);
    expect(status.running).toBe(false);
    expect(status.latest?.lastError).toBeTruthy();
    expect(JSON.stringify(status.latest?.lastError)).not.toContain('secret-value');
    await service.summarize(scope, async () => {});
    expect((await service.status(scope)).messageCount).toBe(0);
  });

  it('rolls back the saved result when consuming messages fails', async () => {
    await service.capture(session('transaction'));
    const transact = ctx.database.withTransaction.bind(ctx.database);
    const spy = vi.spyOn(ctx.database, 'withTransaction').mockImplementationOnce(operation => transact(database => operation(new Proxy(database, {
      get(target, property, receiver) {
        if (property === 'remove') return async () => { throw new Error('storage failure'); };
        return Reflect.get(target, property, receiver);
      },
    }))));
    await expect(service.summarize(scope, async () => {})).rejects.toThrow('storage failure');
    spy.mockRestore();
    const status = await service.status(scope);
    expect(status.messageCount).toBe(1);
    expect(status.latest?.summary).toBe('');
  });

  it('pins the active snapshot and bounds new arrivals independently', async () => {
    service = new GroupSummaryService(ctx.database, runtime, { ...config, maxMessages: 3 });
    for (let i = 0; i < 3; i++) await service.capture(session(String(i)));
    const gate = deferred<{ text: string }>();
    executeChat.mockImplementationOnce(() => gate.promise);
    const run = service.summarize(scope, async () => {});
    await vi.waitFor(() => expect(executeChat).toHaveBeenCalledOnce());
    for (let i = 3; i < 10; i++) await service.capture(session(String(i)));
    expect((await service.status(scope)).messageCount).toBe(6);
    gate.resolve({ text: '{"summary":"前三条消息的总结。"}' });
    await run;
    expect((await ctx.database.get(TABLES.message, scope)).map(row => row.platformMessageId)).toEqual(['7', '8', '9']);
  });

  it('retains the buffer and last result across database restart', async () => {
    await service.capture(session('summarized'));
    await service.summarize(scope, async () => {});
    await service.capture(session('pending'));
    service.dispose();
    await ctx.stop();
    await openDatabase();
  await installFeatureHistory(ctx);
    service = new GroupSummaryService(ctx.database, runtime, config);
    expect((await service.status(scope))).toMatchObject({ messageCount: 1, latest: { messageCount: 1 } });
  });

  it('aborts generation on plugin disposal without consuming messages', async () => {
    await service.capture(session('abort'));
    executeChat.mockImplementationOnce(({ signal }) => new Promise((_resolve, reject) => {
      signal!.addEventListener('abort', () => reject(signal!.reason), { once: true });
    }));
    const run = service.summarize(scope, async () => {});
    await vi.waitFor(() => expect(executeChat).toHaveBeenCalledOnce());
    service.dispose();
    await expect(run).rejects.toThrow('停止');
    expect((await service.status(scope)).messageCount).toBe(1);
  });
});

describe('QQ group summary command', () => {
  it('releases the service on plugin reload and preserves pending messages', async () => {
    ctx.set('modelRuntime', runtime);
    const plugin = { name: 'summary-test', inject: ['database', 'modelRuntime', 'nativeFeatureChat'], apply };
    const first = ctx.plugin(plugin, config)!;
    await vi.waitFor(() => expect(ctx.get('groupSummary')).toBeTruthy());
    const previous = ctx.get('groupSummary')!;
    await previous.capture(session('reload'));
    await first.dispose();
    expect(ctx.get('groupSummary')).toBeUndefined();
    ctx.plugin(plugin, config);
    await vi.waitFor(() => expect(ctx.get('groupSummary')).toBeTruthy());
    expect(ctx.get('groupSummary')).not.toBe(previous);
    expect((await ctx.get('groupSummary')!.status(scope)).messageCount).toBe(1);
  });

  it('captures chat and handles mentioned commands without invoking the chat model', async () => {
    let capture!: Parameters<Context['middleware']>[0];
    Object.defineProperty(ctx, 'middleware', { value: vi.fn(middleware => { capture = middleware; }), configurable: true });
    ctx.set('modelRuntime', runtime);
    apply(ctx, config);
    const handler = commandHandler(ctx);
    const mentioned = (id: string, content: string) => session(id, content, { stripped: { content, atSelf: true } });

    new FeatureCommands<string>(ctx, { id: 'binding', title: '绑定', description: '确认绑定', commandId: value => value, reference: () => '' }, async () => '完成')
      .add('教务确认 <code>', '确认绑定', () => 'confirm');
    await capture(mentioned('secret', '教务确认 secret-code'), vi.fn() as never);
    const chat = vi.fn();
    await capture(session('chat'), chat as never);
    await capture(session('topic', '今天讨论群聊总结'), chat as never);
    const casual = mentioned('casual', '群聊总结 明天');
    expect(ctx.nativeFeatureChat!.isCommandRequest(casual)).toBe(false);
    expect(chat).toHaveBeenCalledTimes(2);
    expect((await service.status(scope)).messageCount).toBe(2);

    const status = mentioned('status', '群聊总结状态');
    await capture(status, vi.fn() as never);
    await handler(status);
    expect(String(vi.mocked(status.send).mock.calls[0][0])).toContain('待总结 2 条');

    const command = mentioned('command', '群聊总结');
    const next = vi.fn();
    await capture(command, vi.fn() as never);
    await handler(command, next);
    expect(next).not.toHaveBeenCalled();
    expect(command.send).toHaveBeenCalledOnce();
    expect(String(vi.mocked(command.send).mock.calls[0][0])).toContain('群聊总结 · 2 条消息');
    expect(await ctx.database.get(TABLES.message, scope)).toHaveLength(0);

    const help = mentioned('help', '群聊总结 帮助');
    await handler(help);
    expect(String(vi.mocked(help.send).mock.calls[0][0])).toContain('群聊总结状态：查看待总结条数');
    const unknown = mentioned('unknown', '群聊总结 明天');
    const fallback = vi.fn();
    await handler(unknown, fallback);
    expect(fallback).toHaveBeenCalledOnce();
    expect(unknown.send).not.toHaveBeenCalled();
  });

  it('retains pending chat after unconfirmed delivery and escapes generated tags', async () => {
    ctx.set('modelRuntime', runtime);
    apply(ctx, config);
    await service.capture(session('pending'));
    executeChat.mockResolvedValue({ text: JSON.stringify({ summary: '<at id="all"/>' }) });
    const value = session('send', '群聊总结', { stripped: { content: '群聊总结', atSelf: true } });
    vi.mocked(value.send).mockResolvedValueOnce([]);
    await commandHandler(ctx)(value);
    expect(String(vi.mocked(value.send).mock.calls[0][0])).toContain('&lt;at id="all"/&gt;');
    expect(String(vi.mocked(value.send).mock.calls[1][0])).toContain('未确认');
    expect((await service.status(scope)).messageCount).toBe(1);
  });

  it('keeps each speaker attached to their complete text across chunk boundaries', () => {
    const text = '中文😀"\\\n'.repeat(20);
    const speakers = [{ senderId: '201', senderName: '小红' }, { senderId: '202', senderName: '小明' }];
    const rows = speakers.map((speaker, index) => ({
      ...scope, ...speaker, id: index + 1, platformMessageId: String(index), capturedAt: 0, text, media: [],
    }));
    const chunks = [...splitTranscript(rows, 180)];
    for (const speaker of speakers) {
      const parts = chunks.filter(chunk => chunk.includes(speaker.senderName));
      expect(parts.length).toBeGreaterThan(1);
      expect(parts.map(chunk => {
        const [header, ...body] = chunk.split('\n');
        expect(header).toContain(speaker.senderId);
        return body.join('\n');
      }).join('')).toBe(text);
    }
    for (const chunk of chunks) expect(Buffer.byteLength(JSON.stringify(chunk)) - 2).toBeLessThanOrEqual(180);
  });

  it('fits attributed messages into the minimum supported model window', () => {
    const window = createSummaryWindow(4096, 4096, config.maxOutputTokens, config.prompt);
    const messages = [{
      ...scope, id: 1, platformMessageId: '1', senderId: '200', senderName: '小明', capturedAt: 0,
      text: '周五交初稿。'.repeat(100), media: [{ type: 'image', description: '项目进度图' }],
    }];
    const chunks = [...splitTranscript(messages, window.chunkBytes)];
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      const request = window.build('小明提出周五交初稿。', chunk);
      expect(Buffer.byteLength(JSON.stringify(request)) + request.maxOutputTokens! + 1024).toBeLessThanOrEqual(4096);
    }
    expect(chunks.map(chunk => chunk.split('\n').slice(1).join('\n')).join('')).toBe(`${messages[0].text}\n媒体描述：${JSON.stringify(messages[0].media)}`);
    expect(() => [...splitTranscript([{ ...messages[0], senderName: '昵称'.repeat(100) }], window.chunkBytes)]).toThrow('发言人信息');
  });
});
