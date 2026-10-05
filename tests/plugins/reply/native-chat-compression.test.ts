vi.mock('koishi', async () => { const { createRequire } = await import('node:module'); return createRequire(process.cwd() + '/package.json')('koishi'); });
import '../../../src/plugins/shared/chatluna-init.js';
import { createRequire } from 'node:module';
import { AIMessage, HumanMessage } from '@langchain/core/messages';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { compressNativeHistory, QQ_HISTORY_COMPRESSION_INSTRUCTION } from '../../../src/plugins/reply/native-chat.js';
import { formatQqbotSpeakerLine } from '../../../src/plugins/shared/speaker-format.js';
const require = createRequire(process.cwd() + '/package.json');

const conversation = { id: 'group', title: 'test', model: 'test/model', preset: 'test' };

let ctx: any;
let chat: any;
let history: any;
let active: Map<string, unknown>;
let compressConversation: ReturnType<typeof vi.fn>;
let generatePrompt: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  const { Context } = require('koishi');
  const { ChatLunaService } = require('koishi-plugin-chatluna/services/chat');
  const { ChatInterface } = require('koishi-plugin-chatluna/llm-core/chat/app');
  const { KoishiChatMessageHistory } = require('koishi-plugin-chatluna/llm-core/memory/message');
  ctx = new Context();
  ctx.plugin(require('@koishijs/plugin-database-memory').default);
  await ctx.start();
  ChatLunaService.prototype._defineDatabase.call({ ctx });
  await ctx.model.prepared();
  await ctx.database.create('chatluna_conversation', conversation);
  active = new Map();
  // The model is the external boundary: one token per character and a 400-token window.
  generatePrompt = vi.fn(async () => ({ generations: [[{ text: 'summary', message: new AIMessage('summary') }]] }));
  const model = {
    callKeys: [],
    invocationParams: () => ({}),
    getModelMaxContextSize: () => 400,
    getNumTokens: async (text: string) => text.length,
    generatePrompt,
  };
  const service: any = {
    currentConfig: { infiniteContext: true, infiniteContextThreshold: 0.85 },
    conversation: { getConversation: async (id: string) => (id === conversation.id ? conversation : undefined) },
    conversationRuntime: { activeByConversation: active },
  };
  ctx.provide('chatluna', service);
  chat = new ChatInterface(ctx, { conversationId: 'group', preset: { value: { config: {} } }, autoTitle: false }, service);
  history = new KoishiChatMessageHistory(ctx, 'group', 100, service);
  await history.loadConversation();
  chat._chatHistory = history;
  chat.getChatLunaLLMChainWrapper = async () => ({ model });
  // Upstream runs this under the conversation and platform locks; the chat interface does the work.
  compressConversation = vi.fn((_record: unknown, force: boolean, instruction: string) => chat.compressContext(force, instruction));
  service.conversationRuntime.compressConversation = compressConversation;
});

afterEach(async () => { await ctx.stop(); });

async function seedGroupHistory(lines: number) {
  await history.addMessages(Array.from({ length: lines }, (_, i) =>
    new HumanMessage(formatQqbotSpeakerLine(i % 2 ? '10002' : '10001', i % 2 ? '阿祥' : '小王', `第${i}条消息`))));
}

it('asks ChatLuna for threshold-gated compression with the speaker-aware instruction', async () => {
  await seedGroupHistory(2);

  await compressNativeHistory(ctx, 'group');

  expect(compressConversation).toHaveBeenCalledWith(conversation, false, QQ_HISTORY_COMPRESSION_INSTRUCTION);
  // Below the threshold ChatLuna neither summarizes nor rewrites history.
  expect(generatePrompt).not.toHaveBeenCalled();
  expect((await history.getMessages()).map((m: any) => m.content)).toEqual([
    '[speaker_id=10001 speaker_name="小王"] 第0条消息',
    '[speaker_id=10002 speaker_name="阿祥"] 第1条消息',
  ]);
});

it.each([
  ['another request is running on the conversation', () => { active.set('group', {}); }, 'group'],
  ['the conversation does not exist', () => {}, 'missing'],
])('skips compression when %s', async (_case, arrange, id) => {
  await seedGroupHistory(12);
  arrange();

  await compressNativeHistory(ctx, id);

  expect(compressConversation).not.toHaveBeenCalled();
  expect(await history.getMessages()).toHaveLength(12);
});
