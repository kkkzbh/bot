import '../shared/chatluna-init.js';
import { Schema, type Context, type Session } from 'koishi';
import type { ChatLunaService } from 'koishi-plugin-chatluna/services/chat';
import type { ModelRuntimeClient } from '../model-config/index.js';
import { resolveChatLunaRoomLike, type QqbotChatLunaContextOptionsLike } from '../shared/chatluna-conversation.js';
import { registerPromptFragment } from '../shared/prompt-context/index.js';
import type { MemoryConfig } from '../../types/memory.js';
import type { MemoryAdminServiceLike } from '../../admin/contracts/memory.js';
import { MemoryAdminService } from './admin.js';
import { registerMemoryCommands } from './commands.js';
import { renderMemoryCardImage } from './card.js';
import { MemoryConsolidator } from './consolidation.js';
import { recallForTurn } from './context.js';
import { EmbeddingClient } from './embedding-client.js';
import { MemoryMessageLog } from './message-log.js';
import { dropRetiredMemoryTables } from './retired-tables.js';
import { ensureMemoryTables } from './schema.js';
import { MemorySegmenter, nextNightlyAt } from './segmenter.js';
import { MemoryStore } from './store.js';
import { createMemoryTools } from './tools.js';
import { MemoryExtractionWorker } from './worker.js';

const ChatLunaChains = require('koishi-plugin-chatluna/chains') as { ChainMiddlewareRunStatus: { CONTINUE: number } };

interface ChainBuilder {
  after(name: string): ChainBuilder;
  before(name: string): ChainBuilder;
}
interface ChatChainLike {
  middleware(name: string, run: (session: unknown, context: unknown) => Promise<number>, ctx: Context): ChainBuilder;
}

export const name = 'memory';
export const inject = { required: ['database'], optional: ['modelRuntime', 'chatluna', 'puppeteer'] } as const;
export type Config = MemoryConfig;
export const Config: Schema<Config> = Schema.intersect([
  Schema.object({
    retentionDays: Schema.natural().min(1).max(365).default(30).description('原始消息保留天数。'),
  }).description('原始消息'),
  Schema.object({
    groupAllowlist: Schema.array(Schema.string().pattern(/^\d+$/)).role('table').default([]).description('整理长期记忆的群号。'),
    privateEnabled: Schema.boolean().default(true).description('整理私聊的长期记忆。'),
    dailyBudget: Schema.natural().min(1).max(48).default(4).description('每个会话每天的整理次数。窗口按最近 24 小时的消息量除以这个次数计算。'),
    windowMinTokens: Schema.natural().min(1000).max(100000).default(6000).description('窗口下限（token）。'),
    windowMaxTokens: Schema.natural().min(1000).max(100000).default(24000).description('窗口上限（token）。'),
    globalDailyLimit: Schema.natural().min(1).max(1000).default(60).description('所有会话每天的整理总次数；超出后推迟到夜间。'),
    nightlyHour: Schema.natural().min(0).max(23).default(4).description('夜间处理的小时（服务器本地时间）。'),
    expiryDays: Schema.natural().min(1).max(365).default(28).description('片段最早的消息达到这个天数时强制整理，应小于原始消息保留天数。'),
    requestTimeoutMs: Schema.natural().min(10000).max(600000).default(180000).description('单次整理请求的超时（毫秒）。'),
  }).description('长期记忆整理'),
  Schema.object({
    consolidationIntervalDays: Schema.natural().min(1).max(90).default(7).description('定期整理的间隔天数：合并重复事实、清理长期不用的事实、重建画像。在夜间处理的小时执行。'),
    maxActiveFacts: Schema.natural().min(20).max(5000).default(300).description('每人有效事实的上限；超出时淘汰不重要且长期未用到的事实。'),
  }).description('定期整理'),
  Schema.object({
    embeddingBaseUrl: Schema.string().default('').description('Embedding 服务地址。'),
    embeddingApiKey: Schema.string().role('secret').default('').description('Embedding 服务密钥。'),
    embeddingModel: Schema.string().default('Qwen3-Embedding-0.6B-Q8_0').description('向量模型标识，随向量一起保存。'),
  }).description('Embedding'),
]);

const MAINTENANCE_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** Recall runs before every reply, so its embedding call must stay short. */
const RECALL_EMBEDDING_TIMEOUT_MS = 1500;

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function apply(ctx: Context, config: Config): void {
  ensureMemoryTables(ctx);
  const logger = ctx.logger(name);
  const modelRuntime = (ctx as Context & { modelRuntime?: ModelRuntimeClient }).modelRuntime;
  const embeddings = new EmbeddingClient({ baseUrl: config.embeddingBaseUrl, apiKey: config.embeddingApiKey, model: config.embeddingModel });
  const worker = modelRuntime ? new MemoryExtractionWorker(ctx.database, config, modelRuntime, embeddings, logger) : null;
  const segmenter = new MemorySegmenter(ctx.database, config, Date.now, () => worker?.wake());
  const log = new MemoryMessageLog(ctx.database, config, Date.now, (message) => segmenter.attach(message));
  const store = new MemoryStore(ctx.database, new EmbeddingClient({
    baseUrl: config.embeddingBaseUrl, apiKey: config.embeddingApiKey, model: config.embeddingModel, timeoutMs: RECALL_EMBEDDING_TIMEOUT_MS,
  }), embeddings);
  ctx.inject(['nativeFeatureChat'], scoped => {
    registerMemoryCommands(scoped, store, view => {
      if (!ctx.puppeteer) throw new Error('记忆卡片渲染服务尚未就绪，请稍后重试。');
      return renderMemoryCardImage(ctx.puppeteer, view);
    });
  });
  const consolidator = new MemoryConsolidator(ctx.database, config, modelRuntime ?? null, embeddings, logger);
  ctx.provide('qqbotMemory');
  ctx.set('qqbotMemory', new MemoryAdminService(ctx.database, config, store, segmenter, consolidator, () => worker?.wake()));

  ctx.middleware(async (session, next) => {
    // Command requests are represented by the feature bridge, including its redaction rules.
    try { if (!ctx.get('nativeFeatureChat')?.isCommandRequest(session)) await log.captureIncoming(session); }
    catch (error) {
      logger.warn('raw message capture failed: conversation=%s message=%s error=%s', session.channelId, session.messageId, describe(error));
    }
    return next();
  }, true);

  ctx.on('qqbot/reply-delivered', (event) => {
    log.captureReply(event).catch((error) => {
      logger.warn('bot reply capture failed: conversation=%s run=%s error=%s', event.conversationKey, event.runId, describe(error));
    });
  });

  // Segments nearing expiry are queued before their oldest raw messages are purged.
  const maintain = async () => {
    try {
      const expired = await segmenter.closeExpired();
      if (expired) logger.info('queued %d segments nearing raw message expiry', expired);
      const removed = await log.purgeExpired();
      if (removed) logger.info('purged %d raw messages older than %d days', removed, config.retentionDays);
    } catch (error) {
      logger.warn('memory maintenance failed: %s', describe(error));
    }
  };
  ctx.on('ready', async () => {
    try {
      const dropped = dropRetiredMemoryTables(ctx.database);
      if (dropped.length) logger.info('dropped %d retired memory tables: %s', dropped.length, dropped.join(', '));
    } catch (error) {
      logger.warn('retired memory table cleanup failed: %s', describe(error));
    }
    await maintain();
    await worker?.start().catch((error) => logger.warn('memory worker start failed: %s', describe(error)));
  });
  ctx.setInterval(maintain, MAINTENANCE_INTERVAL_MS);
  ctx.on('dispose', async () => {
    await Promise.all([worker?.stop(), consolidator.stop()]);
  });

  // Consolidation checks each night whether its interval has passed.
  const scheduleConsolidation = () => {
    ctx.setTimeout(async () => {
      try {
        if (!consolidator.isRunning && await consolidator.due()) await consolidator.run('schedule');
      } catch (error) {
        logger.warn('scheduled memory consolidation failed: %s', describe(error));
      }
      scheduleConsolidation();
    }, nextNightlyAt(Date.now(), config.nightlyHour) - Date.now());
  };
  ctx.on('ready', scheduleConsolidation);

  let chatRegistered = false;
  const registerChat = () => {
    const chatluna = (ctx as Context & { chatluna?: ChatLunaService }).chatluna;
    const chain = chatluna?.chatChain as unknown as ChatChainLike | undefined;
    if (chatRegistered || !chatluna || !chain) return;
    chatRegistered = true;
    chain.middleware('qqbot_user_memory', async (rawSession: unknown, rawContext: unknown) => {
      const session = rawSession as Session;
      const context = rawContext as { options?: QqbotChatLunaContextOptionsLike & { inputMessage?: { content?: unknown } } };
      const conversationId = resolveChatLunaRoomLike(context.options)?.conversationId;
      if (!conversationId) return ChatLunaChains.ChainMiddlewareRunStatus.CONTINUE;
      try {
        const { context: memory, factIds } = await recallForTurn(store, session, context.options?.inputMessage?.content, logger);
        if (memory) {
          registerPromptFragment(conversationId, {
            source: 'qqbot_user_memory', title: 'Long-term Memory', authority: 'reference', trust: 'untrusted',
            ttl: 'turn', channel: 'required', payload: { kind: 'json', value: memory },
          });
          store.markRecalled(factIds).catch((error) => logger.warn('memory recall bookkeeping failed: %s', describe(error)));
        }
      } catch (error) {
        logger.warn('memory recall failed: conversation=%s error=%s', conversationId, describe(error));
      }
      return ChatLunaChains.ChainMiddlewareRunStatus.CONTINUE;
    }, ctx)
      .after('qqbot_turn_context')
      .before('qqbot_reply_prompt_compiler')
      .before('lifecycle-handle_command');
    for (const [toolName, tool] of Object.entries(createMemoryTools(store))) {
      ctx.effect(() => chatluna.platform.registerTool(toolName, {
        name: toolName, description: tool.description, selector: () => true,
        authorization: (session) => session?.platform === 'onebot', createTool: tool.create,
        meta: { source: 'extension', group: 'memory', tags: ['memory'] },
      }));
    }
    logger.info('memory recall and tools registered.');
  };
  ctx.on('ready', registerChat);
  ctx.on('chatluna/chat-chain-added', registerChat);
}

declare module 'koishi' {
  interface Context { qqbotMemory: MemoryAdminServiceLike }
}
