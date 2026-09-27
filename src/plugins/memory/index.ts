import { Schema, type Context } from 'koishi';
import type { MemoryConfig } from '../../types/memory.js';
import { MemoryMessageLog } from './message-log.js';
import { ensureMemoryTables } from './schema.js';

export const name = 'memory';
export const inject = { required: ['database'] } as const;
export type Config = MemoryConfig;
export const Config: Schema<Config> = Schema.object({
  retentionDays: Schema.natural().min(1).max(365).default(30).description('原始消息保留天数。'),
});

const PURGE_INTERVAL_MS = 6 * 60 * 60 * 1000;

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function apply(ctx: Context, config: Config): void {
  ensureMemoryTables(ctx);
  const logger = ctx.logger(name);
  const log = new MemoryMessageLog(ctx.database, config);

  ctx.middleware(async (session, next) => {
    try { await log.captureIncoming(session); }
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

  const purge = () => log.purgeExpired()
    .then((removed) => { if (removed) logger.info('purged %d raw messages older than %d days', removed, config.retentionDays); })
    .catch((error) => logger.warn('raw message purge failed: %s', describe(error)));
  ctx.on('ready', purge);
  ctx.setInterval(purge, PURGE_INTERVAL_MS);
}
