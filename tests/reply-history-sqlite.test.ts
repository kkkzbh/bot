import { migrateDeliveryMarkers } from '../src/plugins/reply/delivery/migrate-native-history.js';
import { reconcileNativeHistory } from '../src/plugins/reply/native-history.js';
import { AIMessage, HumanMessage, type BaseMessage } from '@langchain/core/messages';
import type SQLiteDriver from '@koishijs/plugin-database-sqlite';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Context } from 'koishi';
import { expect, it } from 'vitest';
import {
  registerReplyDeliveryCheckpointTable,
  ReplyDeliveryCheckpointStore,
} from '../src/plugins/reply/delivery/checkpoint-store.js';
import { recoverReplyDeliveryCheckpoints } from '../src/plugins/reply/delivery/recovery.js';
import { createChatLunaHistoryWriter } from '../src/plugins/shared/chatluna-history.js';

const require = createRequire(join(process.cwd(), 'package.json'));

it('recovers an old delivery through SQLite while preserving successor fields and replay identity', async () => {
  await mkdir(join(process.cwd(), '.runtime/tmp'), { recursive: true });
  const directory = await mkdtemp(join(process.cwd(), '.runtime/tmp/reply-history-sqlite-'));
  const path = join(directory, 'history.db');
  const { Context: KoishiContext } = require('koishi') as { Context: new () => Context };
  const driver = (require('@koishijs/plugin-database-sqlite') as { default: typeof SQLiteDriver }).default;
  const { ChatLunaService } = require('koishi-plugin-chatluna/services/chat') as typeof import('koishi-plugin-chatluna/services/chat');
  const { KoishiChatMessageHistory } = require('koishi-plugin-chatluna/llm-core/memory/message') as {
    KoishiChatMessageHistory: new (ctx: Context, conversationId: string, limit: number, chatluna: unknown) => {
      addMessages(messages: BaseMessage[]): Promise<void>;
      loadConversation(): Promise<void>;
      getMessages(): Promise<BaseMessage[]>;
      normalizeResearchReplyHistory(requestId: string, text: string, disposition: 'retain_request' | 'drop_request', updatedAt?: Date): Promise<{ requestBoundaryFound: boolean }>;
    };
  };
  const ctx = new KoishiContext();
  let raw: DatabaseSync | undefined;
  try {
    ctx.plugin(driver, { path });
    await ctx.start();
    ChatLunaService.prototype['_defineDatabase'].call({ ctx } as never);
    registerReplyDeliveryCheckpointTable(ctx.model);
    await (ctx.model as unknown as { prepared(): Promise<void> }).prepared();
    await ctx.database.upsert('chatluna_conversation' as never, [{
      id: 'conversation', latestMessageId: null, updatedAt: new Date(0),
    }] as never);
    let history = new KoishiChatMessageHistory(ctx, 'conversation', 100, {} as never);
    await history.addMessages([
      new HumanMessage('prefix'),
      new AIMessage('previous answer'),
      new HumanMessage({ content: 'request', response_metadata: { chatluna: { requestId: 'request' } } }),
      new AIMessage({ content: 'raw response', response_metadata: { chatluna: { requestId: 'request' } } }),
    ]);
    const writer = await createChatLunaHistoryWriter({
      database: ctx.database as never,
      logger: ctx.logger('history-test'),
      conversationId: 'conversation',
      chatluna: {
        conversationRuntime: {
          withConversationLock: async (_id, callback) => callback(),
          clearConversationCache: async () => { history = new KoishiChatMessageHistory(ctx, 'conversation', 100, {} as never); await history.loadConversation(); },
        },
      },
    });
    await writer.addMessages([
      new HumanMessage({ content: 'native request', response_metadata: { chatluna: { recordId: 'native-human' } } }),
      new AIMessage('native response'),
    ]);
    await writer.addMessages([new AIMessage('scheduled notification')]);
    ctx.provide('chatluna', { conversationRuntime: { withConversationLock: async (_id: string, fn: () => unknown) => fn(), ensureChatInterface: async () => ({ chatHistory: history }) } } as never);
    raw = new DatabaseSync(path);
    raw.prepare('UPDATE chatluna_message SET tool_calls = NULL WHERE id = ?').run('native-human');
    const checkpointStore = new ReplyDeliveryCheckpointStore(ctx.database as never);
    const checkpoint = await checkpointStore.beginRequest('request', 'conversation');
    await checkpointStore.markRequestBoundaryPersisted(checkpoint);
    const unit = {
      index: 0, kind: 'text-line', payload: { content: 'confirmed' }, historyText: 'confirmed', persistToHistory: true,
    };
    await checkpointStore.setPlannedUnits(checkpoint, [unit]);
    await checkpointStore.beginUnit(checkpoint, 0);
    await checkpointStore.confirmUnit(checkpoint, unit, ['receipt']);
    await checkpointStore.beginReconciliation(checkpoint, 'retain_request', 'confirmed');
    await checkpointStore.markReconciliationFailed(checkpoint, new Error('interrupted before reconciliation'));
    await migrateDeliveryMarkers(ctx);
    history = new KoishiChatMessageHistory(ctx, 'conversation', 100, {} as never);
    await history.loadConversation();
    const before = raw.prepare('SELECT * FROM chatluna_message ORDER BY rowid').all();
    await migrateDeliveryMarkers(ctx);
    expect(raw.prepare('SELECT * FROM chatluna_message ORDER BY rowid').all()).toEqual(before);
    const result = await recoverReplyDeliveryCheckpoints({
      store: checkpointStore,
      reconcileHistory: (input) => reconcileNativeHistory(ctx, { conversationId: 'conversation', requestId: input.requestId }, input.confirmedVisibleText),
    });
    expect(result).toEqual({ scanned: 1, reconciled: 1, outcomeUnknown: 0 });
    const after = raw.prepare('SELECT * FROM chatluna_message ORDER BY rowid').all();
    for (const row of before.filter((_row, idx) => idx !== 3)) {
      expect(after.find((item) => item.id === row.id)).toEqual({
        ...row,
      });
    }
    expect((await history.getMessages()).map((msg) => msg.content)).toEqual([
      'prefix', 'previous answer', 'request', 'confirmed', 'native request', 'native response', 'scheduled notification',
    ]);
    const conversation = raw.prepare('SELECT * FROM chatluna_conversation').all();
    await reconcileNativeHistory(ctx, { conversationId: 'conversation', requestId: 'request' }, 'confirmed');
    expect(raw.prepare('SELECT * FROM chatluna_message ORDER BY rowid').all()).toEqual(after);
    expect(raw.prepare('SELECT * FROM chatluna_conversation').all()).toEqual(conversation);
  } finally {
    raw?.close();
    await ctx.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
