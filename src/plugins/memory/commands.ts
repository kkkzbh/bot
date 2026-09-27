import { h, type Context, type Session } from 'koishi';
import { FeatureCommands } from '../shared/feature-commands.js';
import { createBypassLineSplitOptions, resolveReplyQueueKey } from '../shared/outbound/index.js';
import { buildMemoryCardView, type MemoryCardRenderer } from './card.js';
import type { MemoryStore } from './store.js';

type MemoryCommand =
  | { kind: 'list'; page: number }
  | { kind: 'privateOpen'; open: boolean }
  | { kind: 'forget'; factId: number }
  | { kind: 'forgetMe'; confirmed: boolean };

const CONFIRM_WINDOW_MS = 5 * 60 * 1000;

async function reply(session: Session, text: string): Promise<void> {
  await session.send(h.text(text), createBypassLineSplitOptions(session));
}

export function registerMemoryCommands(ctx: Context, store: MemoryStore, renderCard: MemoryCardRenderer): FeatureCommands<MemoryCommand> {
  const pendingForgetMe = new Map<string, number>();
  const logger = ctx.logger('memory');
  async function handle(session: Session, command: MemoryCommand): Promise<void> {
    if (session.platform !== 'onebot' || !session.userId || !resolveReplyQueueKey(session)) {
      await reply(session, '记忆命令请在 QQ 群聊或私聊里使用。');
      return;
    }
    const userKey = `${session.platform}:${session.userId}`;
    if (command.kind === 'list') {
      const [facts, [profile], access] = await Promise.all([
        store.activeFacts(userKey), store.profiles([userKey]), store.access({ conversationKey: '', isDirect: true, requesterKey: userKey }),
      ]);
      const view = buildMemoryCardView({
        displayName: session.username || profile?.displayName || session.userId,
        isDirect: !!session.isDirect, facts, profile, page: command.page, privateOpen: access.privateOpen,
      });
      await session.send(await renderCard(view), createBypassLineSplitOptions(session));
      return;
    }
    if (command.kind === 'privateOpen') {
      await store.setPrivateOpen(userKey, command.open);
      await reply(session, command.open
        ? '好的，你在群里找我时，我可以用上私聊里聊过的内容。敏感内容仍然只在私聊里说。'
        : '好的，私聊里的内容不会在群里用到。');
      return;
    }
    if (command.kind === 'forget') {
      await reply(session, await store.forget(userKey, command.factId)
        ? `已忘记 F${command.factId}。`
        : `没有找到属于你的 F${command.factId}。发送“记忆”查看编号。`);
      return;
    }
    const requestedAt = pendingForgetMe.get(userKey);
    if (!command.confirmed || !requestedAt || Date.now() - requestedAt > CONFIRM_WINDOW_MS) {
      pendingForgetMe.set(userKey, Date.now());
      await reply(session, '这会删除我记住的关于你的全部内容，包括事实、参与过的对话摘要和聊天原文，无法恢复。确认请在 5 分钟内发送“忘掉我 确认”。');
      return;
    }
    pendingForgetMe.delete(userKey);
    const removed = await store.forgetUser(userKey);
    await reply(session, `已删除关于你的 ${removed.facts} 条记忆、${removed.episodes} 段对话摘要和 ${removed.messages} 条聊天原文。`);
  }

  return new FeatureCommands<MemoryCommand>(ctx, async (session, command) => {
    try {
      await handle(session, command);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn('memory command failed: command=%s user=%s error=%s', command.kind, session.userId, message);
      await reply(session, `记忆操作失败：${message}`);
    }
  })
    .add('记忆 [页码或操作]', '查看自己的画像、记忆和隐私设置', (action) => action === undefined ? { kind: 'list', page: 1 }
      : /^\d+$/.test(action) ? { kind: 'list', page: Number(action) }
      : action === '开放私聊' ? { kind: 'privateOpen', open: true }
      : action === '关闭私聊' ? { kind: 'privateOpen', open: false } : null)
    .add('忘记 <编号>', '删除一条记忆', (id) => {
      const match = id?.match(/^F?(\d+)$/i);
      return match ? { kind: 'forget', factId: Number(match[1]) } : null;
    })
    .add('忘掉我 [确认]', '删除关于你的全部记忆', (confirm) => confirm === undefined ? { kind: 'forgetMe', confirmed: false }
      : confirm === '确认' ? { kind: 'forgetMe', confirmed: true } : null);
}
