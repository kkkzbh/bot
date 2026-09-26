import { Context, Schema, h, type Session } from 'koishi';
import type { ModelRuntimeClient } from '../model-config/index.js';
import { createBypassLineSplitOptions } from '../shared/outbound/index.js';
import { GroupSummaryError, type GroupSummaryConfig, type GroupSummaryResult } from '../../types/group-summary.js';
import { ensureGroupSummaryTables } from './schema.js';
import { GroupSummaryService, summaryDiagnostic, summaryScope } from './service.js';

export const name = 'group-summary';
export const inject = { required: ['database', 'modelRuntime'] } as const;
export type Config = GroupSummaryConfig;
export const Config: Schema<Config> = Schema.object({
  allowedGroups: Schema.array(Schema.string()).default([]).description('允许使用的群号；留空时对所有 QQ 群启用。'),
  maxMessages: Schema.natural().min(100).max(50000).default(10000).description('每群消息池上限；满后淘汰最旧消息。运行中的总结快照单独保留。'),
  modelWindowTokens: Schema.natural().min(4096).max(262144).default(32768).description('单次总结的上下文上限，同时受所选模型上下文限制；超出时分批合并。'),
  maxOutputTokens: Schema.natural().min(256).max(8192).default(2048).description('单次输出 token 上限。'),
  requestTimeoutMs: Schema.natural().min(1000).max(600000).default(180000).description('每次模型请求的超时（毫秒）。'),
  prompt: Schema.string().max(2000).role('textarea').default('整理主要话题、重要信息、结论和待办，保留不同意见，日常闲聊简要概括。').description('总结关注方向。'),
});

export function summaryCommand(session: Session): string | null {
  const text = String(session.stripped?.content ?? session.content ?? '').trim();
  const match = /^(?:(?:小祥|saki)[\s，,]*)?群聊总结(?:\s*(状态|上次|帮助))?$/iu.exec(text);
  return match ? match[1] ?? '生成' : null;
}

export async function sendSummaryText(session: Session, text: string): Promise<void> {
  // Explicit text prevents model-produced tags from becoming QQ actions or mentions.
  const receipts = await session.send(h.text(text), createBypassLineSplitOptions(session));
  if (!receipts.length) throw new GroupSummaryError('delivery', 'QQ 未确认收到总结消息。');
}

export function renderSummary(result: GroupSummaryResult): string {
  return `群聊总结 · ${result.messageCount} 条消息\n\n${result.summary}`;
}

export function apply(ctx: Context, config: Config): void {
  ensureGroupSummaryTables(ctx);
  const service = new GroupSummaryService(ctx.database, (ctx as Context & { modelRuntime: ModelRuntimeClient }).modelRuntime, config, ctx.logger(name));
  ctx.provide('groupSummary');
  ctx.set('groupSummary', service);
  ctx.on('dispose', () => service.dispose());
  ctx.middleware(async (session, next) => {
    const command = summaryCommand(session);
    const scope = summaryScope(session);
    if (!command) {
      try { await service.capture(session); }
      catch (error) { ctx.logger(name).warn('capture failed: %s', JSON.stringify(summaryDiagnostic(error, 'capture'))); }
      return next();
    }
    if (!scope) { await sendSummaryText(session, '群聊总结请在 QQ 群里使用。'); return; }
    if (!service.allows(scope)) { await sendSummaryText(session, '当前群未启用群聊总结。'); return; }
    if (command === '帮助') {
      await sendSummaryText(session, `发送“群聊总结”整理消息池，分批处理后合并。发送成功后消费本轮消息，新消息留到下次。\n消息池保留最近 ${config.maxMessages} 条。\n群聊总结状态：查看待总结条数\n群聊总结上次：查看最近一次结果`);
      return;
    }
    if (command === '状态' || command === '上次') {
      const status = await service.status(scope);
      await sendSummaryText(session, command === '状态'
        ? `待总结 ${status.messageCount} 条，上限 ${status.maxMessages} 条。${status.running ? '正在总结。' : ''}`
        : status.latest?.summary ? renderSummary(status.latest) : '还没有完成过群聊总结。');
      return;
    }
    try {
      await service.summarize(scope, result => sendSummaryText(session, renderSummary(result)));
    } catch (error) {
      const message = error instanceof GroupSummaryError && ['empty', 'busy', 'access'].includes(error.stage)
        ? error.message
        : `群聊总结失败（${error instanceof GroupSummaryError ? error.stage : 'storage'}）：${String(summaryDiagnostic(error, 'summarize').message)}\n消息池已保留，可稍后重试。`;
      await sendSummaryText(session, message);
    }
  }, true);
}

declare module 'koishi' {
  interface Context { groupSummary: GroupSummaryService; }
}
