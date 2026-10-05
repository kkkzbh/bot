vi.mock('koishi', async () => { const { createRequire } = await import('node:module'); return createRequire(process.cwd() + '/package.json')('koishi'); });
import '../../../src/plugins/shared/chatluna-init.js';
import { createRequire } from 'node:module';
import { AIMessage, HumanMessage } from '@langchain/core/messages';
import { expect, it, vi } from 'vitest';
import { registerNativeChat } from '../../../src/plugins/reply/native-chat.js';
import { reconcileNativeHistory } from '../../../src/plugins/reply/native-history.js';
import { nativeOutputForDelivery } from '../../../src/plugins/reply/native-output.js';
const require = createRequire(process.cwd() + '/package.json');

it('uses native chat persistence for five turns and exposes only confirmed final text to subsequent turns', async () => {
  const { Context } = require('koishi');
  const { ChatLunaService } = require('koishi-plugin-chatluna/services/chat');
  const { ChatInterface } = require('koishi-plugin-chatluna/llm-core/chat/app');
  const { KoishiChatMessageHistory } = require('koishi-plugin-chatluna/llm-core/memory/message');
  const ctx = new Context();
  ctx.plugin(require('@koishijs/plugin-database-memory').default);
  await ctx.start();
  try {
    ChatLunaService.prototype._defineDatabase.call({ ctx });
    await ctx.model.prepared();
    await ctx.database.create('chatluna_conversation', { id: 'native', title: 'test', model: 'test/model', preset: 'test' });
    const service: any = {
      contextManager: { pipeline: () => () => {} },
      currentConfig: { infiniteContext: false, rawOnCensor: false },
      platform: { registerTool: () => () => {} },
      registerCallbacksProvider: () => () => {},
      conversationRuntime: { withConversationLock: async (_id: string, fn: () => unknown) => fn() },
    };
    ctx.provide('chatluna', service);
    const chat = new ChatInterface(ctx, { conversationId: 'native', preset: { value: { config: {} } }, autoTitle: false }, service);
    const history = new KoishiChatMessageHistory(ctx, 'native', 100, service);
    await history.loadConversation();
    chat._chatHistory = history;
    service.conversationRuntime.ensureChatInterface = async () => { throw new Error('Recovery must not initialize a model or agent chain.'); };
    registerNativeChat(ctx, { say: async () => true, file: async () => true, observe: () => {} });
    await expect(reconcileNativeHistory(ctx, { conversationId: 'native', requestId: 'absent' }, 'unused')).resolves.toEqual({ requestBoundaryFound: false });
    const boundaries = vi.fn();
    const session = { platform: 'onebot', state: { qqReplyTransport: { handleRequestBoundaryPersisted: boundaries } } };
    for (let i = 0; i < 5; i++) {
      chat.getChatLunaLLMChainWrapper = async () => ({
        call: async () => {
          expect((await history.getMessages()).filter((m: any) => m.getType() === 'ai').map((m: any) => m.content))
            .toEqual(Array.from({ length: i }, (_, n) => `delivered ${n}`));
          return { message: new AIMessage(`planned ${i}`) };
        },
      });
      const result = await chat.chat({
        session, conversationId: 'native', requestId: `r${i}`, variables: {},
        message: new HumanMessage({ content: `question ${i}`, additional_kwargs: { qqbot_request_id: `r${i}` } }),
      });
      expect(result.message.additional_kwargs.qqbot_delivery_request).toBe(`r${i}`);
      await expect(reconcileNativeHistory(ctx, { conversationId: 'native', requestId: `r${i}` }, `delivered ${i}`)).resolves.toEqual({ requestBoundaryFound: true });
      expect(nativeOutputForDelivery(result.message).content).toContain('CHAT_REPLY_V1');
    }
    expect(boundaries).toHaveBeenCalledTimes(5);
    expect(await ctx.database.get('chatluna_message', {})).toHaveLength(10);
    chat.getChatLunaLLMChainWrapper = async () => ({ call: async () => ({ message: new AIMessage('') }) });
    await chat.chat({ session, conversationId: 'native', requestId: 'empty', variables: {}, message: new HumanMessage({ content: 'empty', additional_kwargs: { qqbot_request_id: 'empty' } }) });
    expect(boundaries).toHaveBeenCalledTimes(5);
  } finally { await ctx.stop(); }
});

it('reports provider usage with the call identity of the model context it belongs to', async () => {
  const { Context } = require('koishi');
  const ctx = new Context();
  let provider: any;
  ctx.provide('chatluna', {
    contextManager: { pipeline: () => () => {} },
    platform: { registerTool: () => () => {} },
    registerCallbacksProvider: (fn: unknown) => { provider = fn; return () => {}; },
    createChatModel: async () => ({ value: { getNumTokens: async () => 1, modelInfo: { maxTokens: 1000 } } }),
  });
  await ctx.start();
  try {
    registerNativeChat(ctx, { say: async () => true, file: async () => true, observe: () => {} });
    const contexts: any[] = [];
    const usages: any[] = [];
    ctx.on('qqbot/model-context', async (payload: unknown) => { contexts.push(payload); });
    ctx.on('qqbot/model-usage', async (payload: unknown) => { usages.push(payload); });
    const manager = provider({
      session: { platform: 'onebot' }, requestId: 'r1', conversation: { id: 'c1', model: 'qqbot-codex.main/gpt' },
      message: { additional_kwargs: {} },
    });
    const [handler] = manager.handlers;
    for (const callId of ['call-a', 'call-b']) {
      await handler.handleChatModelStart({}, [[new HumanMessage('hi')]], callId);
      await handler.handleLLMEnd({ generations: [[{ text: '', message: new AIMessage({ content: 'ok', usage_metadata: { input_tokens: 5, output_tokens: 2, total_tokens: 7 } }) }]] }, callId);
    }
    expect(usages.map(usage => usage.context)).toEqual(contexts.map(context => ({
      callId: context.callId, callOrdinal: context.callOrdinal, requestId: 'r1', conversationId: 'c1',
    })));
    expect(usages[1]).toMatchObject({ platform: 'qqbot-codex.main', model: 'gpt', usageMetadata: { input_tokens: 5 } });
  } finally { await ctx.stop(); }
});
