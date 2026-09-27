import { h, type Context, type Session } from 'koishi';
import { FeatureCommands } from '../shared/feature-commands.js';
import { createBypassLineSplitOptions, resolveReplyQueueKey } from '../shared/outbound/index.js';
import type { MemoryFact } from '../../types/memory.js';
import type { MemoryStore } from './store.js';

type MemoryCommand =
  | { kind: 'list' }
  | { kind: 'privateOpen'; open: boolean }
  | { kind: 'forget'; factId: number }
  | { kind: 'forgetMe'; confirmed: boolean };

const CONFIRM_WINDOW_MS = 5 * 60 * 1000;
const LIST_LIMIT = 30;

async function reply(session: Session, text: string): Promise<void> {
  await session.send(h.text(text), createBypassLineSplitOptions(session));
}

function listFacts(facts: MemoryFact[], isDirect: boolean): string {
  const shown = facts.filter((fact) => isDirect || fact.sensitivity === 'open');
  const hidden = facts.length - shown.length;
  const lines = shown.slice(0, LIST_LIMIT).map((fact) => `F${fact.id} ${fact.content}${fact.sensitivity === 'sensitive' ? '（敏感）' : fact.sensitivity === 'private' ? '（私聊）' : ''}`);
  if (shown.length > LIST_LIMIT) lines.push(`……另有 ${shown.length - LIST_LIMIT} 条`);
  if (hidden) lines.push(`另有 ${hidden} 条来自私聊或属于敏感内容，只在私聊里显示。`);
  return lines.join('\n');
}

export function registerMemoryCommands(ctx: Context, store: MemoryStore): FeatureCommands<MemoryCommand> {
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
      if (!facts.length) {
        await reply(session, '我还没有记住关于你的事情。');
        return;
      }
      const header = [
        session.isDirect && profile?.profile ? `画像：${profile.profile}` : '',
        `我记得关于你的 ${facts.length} 件事：`,
      ].filter(Boolean).join('\n');
      const footer = `私聊内容在群里${access.privateOpen ? '可以使用（敏感内容除外）' : '不会使用'}。发送“忘记 <编号>”删除一条，“忘掉我”删除全部。`;
      await reply(session, `${header}\n${listFacts(facts, !!session.isDirect)}\n\n${footer}`);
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
    .add('记忆 [操作]', '查看我记住的关于你的事', (action) => action === undefined ? { kind: 'list' }
      : action === '开放私聊' ? { kind: 'privateOpen', open: true }
      : action === '关闭私聊' ? { kind: 'privateOpen', open: false } : null)
    .add('忘记 <编号>', '删除一条记忆', (id) => {
      const match = id?.match(/^F?(\d+)$/i);
      return match ? { kind: 'forget', factId: Number(match[1]) } : null;
    })
    .add('忘掉我 [确认]', '删除关于你的全部记忆', (confirm) => confirm === undefined ? { kind: 'forgetMe', confirmed: false }
      : confirm === '确认' ? { kind: 'forgetMe', confirmed: true } : null);
}
