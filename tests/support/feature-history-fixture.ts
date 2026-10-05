import { createRequire } from 'node:module';
import { vi } from 'vitest';
import type { Context, Session } from 'koishi';
import { apply } from '../../src/plugins/native-feature-chat/index.js';

const require = createRequire(import.meta.url);
const { ChatLunaService } = require('koishi-plugin-chatluna/services/chat');
const { KoishiChatMessageHistory } = require('koishi-plugin-chatluna/llm-core/memory/message');

/** Real native feature delivery and SQLite history; only ChatLuna routing/cache are replaced. */
export async function installFeatureHistory(ctx: Context) {
  const chatluna = {
    platform: { registerTool: vi.fn(() => () => {}) },
    conversation: { resolveConversation: vi.fn(async (s: Session) => ({ conversation: { id: s.isDirect ? 'private' : 'group' } })) },
    conversationRuntime: {
      clearConversationCache: vi.fn(async () => true),
      withConversationLock: async (_id: string, run: () => Promise<unknown>) => run(),
      clearConversationHistory: vi.fn(async (conversation: { id: string }) => {
        await ctx.database.remove('chatluna_message', { conversationId: conversation.id });
        await ctx.database.set('chatluna_conversation', { id: conversation.id }, { latestMessageId: null });
      }),
    },
  };
  ctx.provide('chatluna', chatluna as never);
  apply(ctx);
  ChatLunaService.prototype._defineDatabase.call({ ctx });
  await ctx.model.prepared();
  for (const id of ['group', 'private']) {
    if (!(await ctx.database.get('chatluna_conversation', { id })).length) {
      await ctx.database.create('chatluna_conversation', { id, title: id, model: 'test/model', preset: 'test' });
    }
  }
  return {
    chatluna,
    async history(id = 'group') {
      const reader = new KoishiChatMessageHistory(ctx, id, 100, chatluna);
      await reader.loadConversation();
      return await reader.getMessages();
    },
  };
}
