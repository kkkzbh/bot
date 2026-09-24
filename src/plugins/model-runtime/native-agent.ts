import type { Context } from 'koishi';
const { Universal } = require('koishi') as typeof import('koishi');
import type { ChatLunaService } from 'koishi-plugin-chatluna/services/chat';

/** Startup dependencies belong to the host; scheduling remains upstream. */
export async function startNativeAgent(ctx: Context, platforms: string[], model: string) {
  const chatluna = ctx.get('chatluna') as ChatLunaService;
  await Promise.all(platforms.map(platform => chatluna.awaitLoadPlatform(platform)));
  const online = () => ctx.bots.some(bot => bot.platform === 'onebot' && bot.status === Universal.Status.ONLINE);
  // Runs after "ready", so every configured QQ bot is registered; without one there is no transport to await.
  const configured = ctx.bots.some(bot => bot.platform === 'onebot');
  if (configured && !online()) {
    await new Promise<void>((resolve, reject) => {
      const dispose = ctx.on('bot-status-updated', () => {
        if (online()) { dispose(); timeout(); resolve(); }
      });
      const timeout = ctx.setTimeout(() => {
        dispose(); reject(new Error('Native Agent startup: QQ connection did not become online within 30 seconds.'));
      }, 30_000);
    });
  }
  chatluna.currentConfig.defaultModel = model;
  chatluna.currentConfig.defaultEmbeddings = '无';
  ctx.plugin(require('koishi-plugin-chatluna-agent'), {});
}
