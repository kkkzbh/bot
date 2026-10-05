import { Context, Schema } from 'koishi';
import { FeatureCommands, commandDelivery } from '../../shared/feature-commands.js';
import type { ModelRuntimeClient } from '../../model-config/index.js';
import { featureFailure } from '../../shared/feature-reply.js';
import { GroupSummaryError, type GroupSummaryConfig, type GroupSummaryResult } from '../../types/group-summary.js';
import { ensureGroupSummaryTables } from './schema.js';
import { GroupSummaryService, summaryDiagnostic, summaryScope } from './service.js';

export const name = 'group-summary';
export const inject = { required: ['database', 'modelRuntime', 'nativeFeatureChat'] } as const;
export type Config = GroupSummaryConfig;
export const Config: Schema<Config> = Schema.object({
  maxMessages: Schema.natural().min(100).max(50000).default(10000).description('每群消息池上限；满后淘汰最旧消息。运行中的总结快照单独保留。'),
  modelWindowTokens: Schema.natural().min(4096).max(262144).default(32768).description('单次总结的上下文上限，同时受所选模型上下文限制；超出时分批合并。'),
  maxOutputTokens: Schema.natural().min(256).max(8192).default(2048).description('单次输出 token 上限。'),
  requestTimeoutMs: Schema.natural().min(1000).max(600000).default(180000).description('每次模型请求的超时（毫秒）。'),
  prompt: Schema.string().max(2000).role('textarea').default('整理主要话题、重要信息、结论和待办，保留不同意见，日常闲聊简要概括。').description('总结关注方向。'),
});

const SUMMARY_ACTIONS = { 状态: '查看待总结条数', 上次: '查看最近一次结果', 帮助: '群聊总结用法' } as const;
type SummaryAction = keyof typeof SUMMARY_ACTIONS | '生成';

export function renderSummary(result: GroupSummaryResult): string {
  return `群聊总结 · ${result.messageCount} 条消息\n\n${result.summary}`;
}

export function apply(ctx: Context, config: Config): void {
  ensureGroupSummaryTables(ctx);
  const service = new GroupSummaryService(ctx.database, (ctx as Context & { modelRuntime: ModelRuntimeClient }).modelRuntime, config, ctx.logger(name));
  ctx.provide('groupSummary');
  ctx.set('groupSummary', service);
  ctx.on('dispose', () => service.dispose());
  const commands = new FeatureCommands<SummaryAction>(ctx, {
    id: 'group-summary', title: '群聊总结', description: '整理群聊消息池，查看待总结条数和上次结果。',
    commandId: action => action, availableIn: session => Boolean(summaryScope(session)), preserveLines: true,
    reference: () => `群聊总结：生成本轮总结，发送成功后消费本轮消息，新消息留到下次。消息池最多 ${config.maxMessages} 条。群聊总结状态：查看待总结条数；群聊总结上次：查看最近一次结果；群聊总结帮助：查看说明。仅支持 QQ 群聊。`,
  }, async (session, action) => {
    const scope = summaryScope(session);
    if (!scope) return featureFailure('群聊总结请在 QQ 群里使用。');
    if (action === '帮助') return `发送“群聊总结”整理消息池，分批处理后合并。发送成功后消费本轮消息，新消息留到下次。\n消息池保留最近 ${config.maxMessages} 条。\n群聊总结状态：查看待总结条数\n群聊总结上次：查看最近一次结果`;
    if (action === '状态' || action === '上次') {
      const status = await service.status(scope);
      return action === '状态'
        ? `待总结 ${status.messageCount} 条，上限 ${status.maxMessages} 条。${status.running ? '正在总结。' : ''}`
        : status.latest?.summary ? renderSummary(status.latest) : '还没有完成过群聊总结。';
    }
    return commandDelivery(async send => {
      try {
        await service.summarize(scope, async result => {
          try { await send(renderSummary(result)); }
          catch (error) { throw new GroupSummaryError('delivery', error instanceof Error ? error.message : String(error)); }
        });
      } catch (error) {
        const message = error instanceof GroupSummaryError && ['empty', 'busy'].includes(error.stage)
          ? error.message
          : `群聊总结失败（${error instanceof GroupSummaryError ? error.stage : 'storage'}）：${String(summaryDiagnostic(error, 'summarize').message)}\n消息池已保留，可稍后重试。`;
        await send(featureFailure(message));
      }
    });
  });
  const isAction = (value: string): value is keyof typeof SUMMARY_ACTIONS => Object.hasOwn(SUMMARY_ACTIONS, value);
  commands.add('群聊总结 [操作]', '整理本轮群聊消息', (value) => value === undefined ? '生成' : isAction(value) ? value : null);
  for (const [item, description] of Object.entries(SUMMARY_ACTIONS)) {
    if (isAction(item)) commands.add(`群聊总结${item}`, description, () => item);
  }

  // Command requests enter model context through the shared, sanitized reply path.
  ctx.middleware(async (session, next) => {
    if (!ctx.nativeFeatureChat!.isCommandRequest(session)) {
      try { await service.capture(session); }
      catch (error) { ctx.logger(name).warn('capture failed: %s', JSON.stringify(summaryDiagnostic(error, 'capture'))); }
    }
    return next();
  }, true);
}

declare module 'koishi' {
  interface Context { groupSummary: GroupSummaryService; }
}
