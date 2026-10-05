import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { AIMessage, HumanMessage } from '@langchain/core/messages';
import { Context, h, type Session } from 'koishi';
import { apply } from '../../../src/plugins/native-feature-chat/index.js';
import { commandHandler } from '../../support/koishi-command-fixture.js';
import { apply as applyPolicy, Config as PolicyConfig } from '../../../src/plugins/feature-policy/index.js';
import { featureReply } from '../../../src/plugins/shared/feature-reply.js';
import { FeatureCommands, commandDelivery, commandHandoff } from '../../../src/plugins/shared/feature-commands.js';
import { beginPromptAssemblyTurn, clearPromptAssemblyTurn, peekPromptFragments } from '../../../src/plugins/shared/prompt-context/index.js';
import type { NativeFeatureChatServiceLike, NativeFeatureReplyInput } from '../../../src/types/native-feature-chat.js';
import { DialogueContributors } from '../../../src/plugins/reply/dialogue/contributors.js';

vi.mock('koishi', async () => (await import('node:module')).createRequire(import.meta.url)('koishi'));
const require = createRequire(import.meta.url);
const { ChatLunaService } = require('koishi-plugin-chatluna/services/chat');
const { KoishiChatMessageHistory } = require('koishi-plugin-chatluna/llm-core/memory/message');
let ctx: Context;
let directory: string;
let service: NativeFeatureChatServiceLike;
let chatluna: any;
let dialogue: DialogueContributors;
const unregisterTool = vi.fn();

function session(changes: Record<string, unknown> = {}): Session {
  return {
    platform: 'onebot', selfId: 'bot', bot: { selfId: 'bot' }, channelId: 'group', guildId: 'group',
    userId: 'alice', author: { nick: '小明' }, messageId: 'source', isDirect: false,
    content: '课表', stripped: { content: '课表' }, send: vi.fn(async () => ['receipt']), ...changes,
  } as unknown as Session;
}
function input(changes: Partial<NativeFeatureReplyInput> = {}): NativeFeatureReplyInput {
  return { featureId: 'hbu-jw', commandId: 'schedule', userText: '课表', replyIndex: 0, success: true,
    reply: h.image(Buffer.from('png'), 'image/png'), contextText: '星期一第 1–2 节：高等数学，A101，王老师。', ...changes };
}
async function history(conversationId = 'group') {
  const reader = new KoishiChatMessageHistory(ctx, conversationId, 100, chatluna);
  await reader.loadConversation();
  return await reader.getMessages();
}

beforeEach(async () => {
  await mkdir('.runtime/tmp', { recursive: true });
  directory = await mkdtemp(join(process.cwd(), '.runtime/tmp/feature-history-'));
  ctx = new Context();
  ctx.plugin(require('@koishijs/plugin-database-sqlite').default, { path: join(directory, 'history.db') });
  chatluna = {
    platform: { registerTool: vi.fn(() => unregisterTool) },
    conversation: { resolveConversation: vi.fn(async (s: Session) => ({ conversationId: s.isDirect ? `private-${s.userId}` : s.channelId })) },
    conversationRuntime: { clearConversationCache: vi.fn(async () => true), withConversationLock: async (_id: string, fn: () => Promise<unknown>) => fn() },
  };
  ctx.provide('chatluna', chatluna);
  dialogue = new DialogueContributors();
  ctx.provide('qqbotDialogue', dialogue);
  apply(ctx);
  service = ctx.nativeFeatureChat!;
  await ctx.start();
  ChatLunaService.prototype._defineDatabase.call({ ctx });
  await ctx.model.prepared();
  for (const id of ['group', 'other-group', 'private-alice']) {
    await ctx.database.create('chatluna_conversation', { id, title: id, model: 'test/model', preset: 'test' });
  }
});
afterEach(async () => {
  clearPromptAssemblyTurn('group');
  await ctx.stop();
  await rm(directory, { recursive: true, force: true });
  vi.clearAllMocks();
});

it('sends only the original card and exposes its semantics to the next native history reader', async () => {
  const caller = session();
  const result = input();
  await service.sendReply(caller, result);
  expect(caller.send).toHaveBeenCalledExactlyOnceWith(result.reply, undefined);
  const messages = await history();
  expect(messages.map((message: any) => message.getType())).toEqual(['human', 'ai']);
  expect(messages[0].content).toContain('[speaker_id=alice speaker_name="小明"] 课表');
  expect(messages[1].content).toContain('recipient=alice');
  expect(messages[1].content).toContain(result.contextText);
  expect(messages[1].additional_kwargs.qqbot_native_feature).toMatchObject({ featureId: 'hbu-jw', role: 'result', success: true });
  expect(messages[1].content).not.toContain('base64');
  const adapterRequire = createRequire(require.resolve('koishi-plugin-chatluna-openai-like-adapter/package.json'));
  const { buildResponseParams } = adapterRequire('@chatluna/v1-shared-adapter');
  const request = await buildResponseParams({ model: 'test/model', input: [...messages, new HumanMessage('刚才高数在哪里上？')], id: 'group' }, {});
  expect(request.input).toContainEqual(expect.objectContaining({ role: 'assistant', content: expect.stringContaining(result.contextText) }));
  expect(JSON.stringify(request.input)).not.toContain('base64');
  expect(chatluna.conversationRuntime.clearConversationCache).toHaveBeenCalledWith('group');

  const nextTurn = new KoishiChatMessageHistory(ctx, 'group', 100, chatluna);
  await nextTurn.loadConversation();
  await nextTurn.addMessages([new AIMessage('下一轮聊天回复')]);
  const reloaded = await history();
  expect(reloaded.map((message: any) => message.content)).toEqual([...messages.map((message: any) => message.content), '下一轮聊天回复']);
});

it('deduplicates a source exchange while separating groups, private chats and later messages', async () => {
  const first = await service.recordExchange(session(), input());
  expect(await service.recordExchange(session(), input())).toEqual(first);
  await service.recordExchange(session({ messageId: 'later', userId: 'bob' }), input({ contextText: '星期三：物理，B201。' }));
  await service.recordExchange(session({ channelId: 'other-group', guildId: 'other-group' }), input());
  await service.recordExchange(session({ isDirect: true, channelId: 'alice', guildId: undefined }), input());
  expect(await ctx.database.get('chatluna_message', {})).toHaveLength(8);
  expect(await history()).toHaveLength(4);
  expect(await history('other-group')).toHaveLength(2);
  expect(await history('private-alice')).toHaveLength(2);
});

it('records only sanitized semantic text supplied by a credential command', async () => {
  await service.sendReply(session(), input({
    commandId: 'confirm', userText: '教务确认 <确认码已隐藏>',
    reply: h.text('https://bind.example/?token=one-time-secret'), contextText: '教务绑定完成。',
  }));
  const serialized = JSON.stringify(await history());
  expect(serialized).toContain('教务绑定完成。');
  expect(serialized).not.toContain('one-time-secret');
});

it('requires nonempty model semantics before sending a card', async () => {
  const caller = session();
  await expect(service.sendReply(caller, input({ contextText: ' ' }))).rejects.toThrow('model context');
  expect(caller.send).not.toHaveBeenCalled();
});

it('keeps unconfirmed sends out of history and does not send an extra reply after history failure', async () => {
  const failed = session({ send: vi.fn(async () => []) });
  await expect(service.sendReply(failed, input())).rejects.toThrow('未确认');
  expect(await history()).toEqual([]);
  const delivered = session();
  chatluna.conversation.resolveConversation.mockRejectedValueOnce(new Error('test conversation unavailable'));
  expect(await service.sendReply(delivered, input())).toBeNull();
  expect(delivered.send).toHaveBeenCalledTimes(1);
  expect(await history()).toEqual([]);
});

it('offers read-only command lookup with actual declarations, aliases and current scope availability', async () => {
  const plugin = ctx.plugin(feature => {
    const commands = new FeatureCommands<string>(feature, {
      id: 'hbu-jw', title: '教务', description: '成绩和课表', commandId: command => command,
      availableIn: s => s.channelId === 'group', reference: () => '课程查询 软件工程：命令名后需要空格。',
    }, async () => { throw new Error('Help must not execute commands.'); });
    commands.add('课程查询 <课程:text>', '查询课程成绩分布', () => 'course', ['查课']);
  })!;
  const tool = chatluna.platform.registerTool.mock.calls[0][1].createTool();
  const caller = session();
  const invoke = async (query: Record<string, unknown>, calling = caller) => JSON.parse(await tool.invoke(query, { configurable: { session: calling } }));
  expect(await invoke({})).toMatchObject({ features: [{ featureId: 'hbu-jw', available: true }] });
  const search = await invoke({ query: '课程查询软件工程' });
  expect(search.features[0]).toMatchObject({ commands: [{ declaration: '课程查询 <课程:text>', aliases: ['查课'] }], reference: expect.stringContaining('需要空格') });
  expect(await invoke({ featureId: 'hbu-jw' }, session({ channelId: 'disabled' }))).toMatchObject({ features: [{ available: false }] });
  expect(await invoke({ query: '查课高数' })).toMatchObject({ features: [{ featureId: 'hbu-jw' }] });
  expect(caller.send).not.toHaveBeenCalled();
  expect(await history()).toEqual([]);
  await expect(tool.invoke({ execute: '课表' } as never, { configurable: { session: caller } })).rejects.toThrow();
  await plugin.dispose();
  expect(await invoke({ featureId: 'hbu-jw' })).toEqual({ status: 'not_found', features: [] });
});

it('registers the tool and injects its entry point without loading full manuals each turn', async () => {
  service.registerCapability({ id: 'test', title: '测试', description: '测试说明', commands: [], availableIn: () => true, matchesCommand: () => false, buildReference: () => '长篇插件手册' });
  expect(chatluna.platform.registerTool).toHaveBeenCalledWith('qqbot_feature_help', expect.objectContaining({ createTool: expect.any(Function) }));
  beginPromptAssemblyTurn('group');
  await dialogue.contextualize({ session: session(), conversationId: 'group', room: { conversationId: 'group' }, options: {} });
  const [fragment] = peekPromptFragments('group');
  expect(fragment).toMatchObject({ authority: 'reference', trust: 'trusted', ttl: 'turn' });
  expect(fragment.payload.value).toContain('qqbot_feature_help');
  expect(fragment.payload.value).not.toContain('长篇插件手册');
});


it('delivers a newly declared command and registers knowledge through one entry point', async () => {
  const command = new FeatureCommands<string>(ctx, {
    id: 'new-feature', title: '新功能', description: '新增卡片', commandId: value => value,
    reference: () => '新命令：显示示例卡片。', requestText: () => '新命令 <参数已隐藏>',
  }, async () => featureReply(h.image(Buffer.from('card'), 'image/png'), '新卡片：共有 3 项。'));
  command.add('新命令 <参数>', '显示卡片', () => 'show', ['新别名']);
  const caller = session({ content: '新别名 hidden-code', stripped: { content: '新别名 hidden-code', atSelf: true } });
  await commandHandler(ctx)(caller);
  expect(caller.send).toHaveBeenCalledTimes(1);
  expect(String(vi.mocked(caller.send).mock.calls[0][0])).toContain('<img');
  const messages = await history();
  expect(messages[1].content).toContain('新卡片：共有 3 项');
  expect(JSON.stringify(messages)).not.toContain('hidden-code');
  expect(service.isCommandRequest(caller)).toBe(true);
  const tool = chatluna.platform.registerTool.mock.calls[0][1].createTool();
  expect(JSON.parse(await tool.invoke({ featureId: 'new-feature' }, { configurable: { session: caller } })))
    .toMatchObject({ features: [{ commands: [{ declaration: '新命令 <参数>', aliases: ['新别名'] }] }] });
});

it('sends explicit copyable text through the same delivery owner with one history exchange', async () => {
  const caller = session();
  await service.sendReply(caller, input({ contextText: '兑换码：ABC123', textCopies: ['ABC123'] }));
  expect(caller.send).toHaveBeenCalledTimes(2);
  expect(String(vi.mocked(caller.send).mock.calls[1][0])).toBe('ABC123');
  expect(await history()).toHaveLength(2);
  await expect(service.sendReply(caller, input({ textCopies: ['not-in-card'] }))).rejects.toThrow('reply context');
  expect(caller.send).toHaveBeenCalledTimes(2);
});

it('clears the routed private conversation through the native runtime and records its receipt', async () => {
  await service.recordExchange(session({ isDirect: true }), input());
  await service.recordExchange(session(), input());
  chatluna.conversation.resolveConversation.mockImplementation(async (s: Session) => ({ conversation: { id: s.isDirect ? 'private-alice' : 'group' } }));
  const clear = vi.fn(async (conversation: { id: string }) => {
    await ctx.database.remove('chatluna_message', { conversationId: conversation.id });
    await ctx.database.set('chatluna_conversation', { id: conversation.id }, { latestMessageId: null });
  });
  chatluna.conversationRuntime.clearConversationHistory = clear;
  applyPolicy(ctx, PolicyConfig({}));
  await vi.waitFor(() => expect(ctx.$commander.get('clear')).toBeTruthy());
  const caller = session({ isDirect: true, messageId: 'clear', content: 'clear', stripped: { content: 'clear' } });
  await commandHandler(ctx)(caller);
  expect(clear).toHaveBeenCalledExactlyOnceWith({ id: 'private-alice' });
  const messages = await history('private-alice');
  expect(messages).toHaveLength(2);
  expect(messages[1].content).toContain('共删除 2 条消息');
  expect(JSON.stringify(messages)).not.toContain('高等数学');
  expect(await history()).toHaveLength(2);
  const group = session({ messageId: 'group-clear', content: 'clear', stripped: { content: 'clear', atSelf: true } });
  await commandHandler(ctx)(group);
  expect(clear).toHaveBeenCalledTimes(1);
  expect(String(vi.mocked(group.send).mock.calls[0][0])).toContain('只能在私聊');
});


it('preserves each delivered result when a command sends more than one reply', async () => {
  new FeatureCommands<string>(ctx, {
    id: 'multiple', title: '多次回复', description: '分步回复', commandId: value => value, reference: () => '',
  }, async () => commandDelivery(async send => {
    await send('结果已经生成。');
    await send('保存结果失败，请稍后重试。');
  })).add('分步', '多次结果', () => 'run');
  const caller = session({ content: '分步', stripped: { content: '分步', atSelf: true } });
  await commandHandler(ctx)(caller);
  expect(caller.send).toHaveBeenCalledTimes(2);
  const messages = await history();
  expect(messages.filter((message: AIMessage) => message.getType() === 'ai').map((message: AIMessage) => message.content))
    .toEqual([expect.stringContaining('结果已经生成'), expect.stringContaining('保存结果失败')]);
});

it('leaves native chat replies with their owner and bridges handoff failures', async () => {
  const run = vi.fn(async () => {});
  new FeatureCommands<string>(ctx, {
    id: 'chat', title: '指导', description: '原生聊天', commandId: value => value, reference: () => '',
  }, async () => commandHandoff(run, () => ({ reply: h.text('指导服务失败'), contextText: '指导服务失败', success: false })))
    .add('指导', '原生指导', () => 'run');
  const caller = session({ content: '指导', stripped: { content: '指导', atSelf: true } });
  await commandHandler(ctx)(caller);
  expect(run).toHaveBeenCalledOnce();
  expect(caller.send).not.toHaveBeenCalled();
  expect(await history()).toEqual([]);
  run.mockRejectedValueOnce(new Error('provider down'));
  await commandHandler(ctx)(caller);
  expect(caller.send).toHaveBeenCalledOnce();
  const messages = await history();
  expect(messages[1].content).toContain('指导服务失败');
  expect(messages[1].additional_kwargs.qqbot_native_feature.success).toBe(false);
});


it('distinguishes addressed command grammar from ordinary group speech', () => {
  new FeatureCommands<string>(ctx, {
    id: 'recognition', title: '识别', description: '命令识别', commandId: value => value, reference: () => '',
  }, async () => '已完成')
    .add('忘记 <编号>', '删除记忆', value => /^F?\d+$/.test(value ?? '') ? 'forget' : null, ['删除记忆']);
  const caller = (content: string, atSelf: boolean) => session({ content, stripped: { content, atSelf } });
  expect(service.isCommandRequest(caller('忘记 F123', true))).toBe(true);
  expect(service.isCommandRequest(caller('删除记忆 F123', true))).toBe(true);
  expect(service.isCommandRequest(caller('忘记 F123', false))).toBe(false);
  expect(service.isCommandRequest(caller('忘记 带伞了', true))).toBe(false);
  expect(service.isCommandRequest(session({ isDirect: true, stripped: { content: '忘记 F123' } }))).toBe(true);
});

it('turns unexpected handler failures into one safe reply with failure history', async () => {
  new FeatureCommands<string>(ctx, {
    id: 'render', title: '菜单', description: '显示菜单', commandId: value => value, reference: () => '',
  }, async () => { throw new Error('renderer unavailable'); }).add('测试菜单', '菜单', () => 'menu');
  const caller = session({ content: '测试菜单', stripped: { content: '测试菜单', atSelf: true } });
  await commandHandler(ctx)(caller);
  expect(caller.send).toHaveBeenCalledOnce();
  const messages = await history();
  expect(messages[1].content).toContain('菜单操作失败');
  expect(messages[1].additional_kwargs.qqbot_native_feature.success).toBe(false);
});
