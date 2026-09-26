import { Logger, type Context, type Session } from 'koishi';
import type { ModelRuntimeClient } from '../model-config/index.js';
import { ModelConfigError, serializeModelConfigDiagnostic } from '../model-config/index.js';
import { normalizeGroupId } from '../shared/group-id.js';
import { resolveSessionDisplayName } from '../shared/session/index.js';
import { createKeyedStrandRunner } from '../shared/outbound/strand.js';
import { redactAdminLogContent } from '../shared/log-redaction.js';
import { GroupSummaryError, type GroupSummaryConfig, type GroupSummaryScope, type GroupSummaryMessage, type GroupSummaryResult } from '../../types/group-summary.js';
import { TABLES } from './schema.js';
import { createSummaryWindow, splitTranscript } from './window.js';

export function summaryScope(session: Session): GroupSummaryScope | null {
  if (session.isDirect || session.platform !== 'onebot') return null;
  const groupId = normalizeGroupId(session.guildId) ?? normalizeGroupId(session.channelId);
  const botSelfId = session.bot.selfId;
  return groupId && botSelfId ? { platform: session.platform, botSelfId, groupId } : null;
}

function scopeKey(scope: GroupSummaryScope): string { return `${scope.platform}:${scope.botSelfId}:group:${scope.groupId}`; }

export class GroupSummaryService {
  private readonly storage = createKeyedStrandRunner();
  private readonly active = new Map<string, number>();
  private readonly shutdown = new AbortController();

  constructor(
    private readonly database: Context['database'],
    private readonly modelRuntime: Pick<ModelRuntimeClient, 'resolve' | 'executeChat'>,
    private readonly config: GroupSummaryConfig,
    private readonly logger = new Logger('group-summary'),
  ) {}

  dispose(): void { this.shutdown.abort(new Error('群聊总结服务已停止。')); }

  allows(scope: GroupSummaryScope): boolean {
    return this.config.allowedGroups.length === 0 || this.config.allowedGroups.includes(scope.groupId);
  }

  async capture(session: Session): Promise<boolean> {
    const scope = summaryScope(session);
    if (!scope || !this.allows(scope) || session.userId === scope.botSelfId) return false;
    const platformMessageId = session.messageId;
    const senderId = session.userId;
    if (!platformMessageId || !senderId) return false;
    const elements = session.elements ?? [];
    const text = elements.filter(element => element.type === 'text')
      .map(element => String(element.attrs.content)).join('').trim();
    const media = elements.filter(element => ['img', 'image', 'audio', 'video', 'file'].includes(element.type))
      .map(element => ({ type: element.type, description: String(element.attrs.alt ?? element.attrs.title ?? element.attrs.name ?? '').slice(0, 500) }));
    if (!text && !media.length) return false;
    return this.storage.run(scopeKey(scope), async () => {
      const existing = await this.database.get(TABLES.message, { ...scope, platformMessageId }, ['id']);
      if (existing.length) return false;
      await this.database.withTransaction(async database => {
        await database.create(TABLES.message, {
          ...scope, platformMessageId, senderId,
          senderName: resolveSessionDisplayName(session), capturedAt: Date.now(), text, media,
        });
        await this.trim(database, scope);
      });
      return true;
    });
  }

  async status(scope: GroupSummaryScope) {
    const [messages, results] = await Promise.all([
      this.database.get(TABLES.message, scope, ['id']),
      this.database.get(TABLES.result, { scopeId: scopeKey(scope) }),
    ]);
    return { messageCount: messages.length, maxMessages: this.config.maxMessages, running: this.active.has(scopeKey(scope)), latest: results[0] ?? null };
  }

  async summarize(scope: GroupSummaryScope, deliver: (result: GroupSummaryResult) => Promise<void>): Promise<GroupSummaryResult> {
    const key = scopeKey(scope);
    if (!this.allows(scope)) throw new GroupSummaryError('access', '当前群未启用群聊总结。');
    if (this.active.has(key)) throw new GroupSummaryError('busy', '本群正在总结，请等这轮完成。');
    this.active.set(key, 0);
    let stage = 'loading';
    try {
      const messages = await this.storage.run(key, async () => {
        const rows = await this.database.get(TABLES.message, scope, { sort: { id: 'asc' } });
        if (!rows.length) throw new GroupSummaryError('empty', '消息池暂时为空，聊一会儿再来总结吧。');
        this.active.set(key, rows.at(-1)!.id);
        return rows;
      });
      stage = 'generating';
      const resolved = this.modelRuntime.resolve('groupSummary.generate');
      if (!resolved.target) throw new GroupSummaryError('model', '请先在模型页面配置群聊总结模型。');
      const window = createSummaryWindow(resolved.target.model.contextSize, this.config.modelWindowTokens, this.config.maxOutputTokens, this.config.prompt);
      let summary = '';
      const transcript = messages.map(formatMessage).join('\n\n');
      for (const chunk of splitTranscript(transcript, window.chunkBytes)) {
        this.shutdown.signal.throwIfAborted();
        const response = await this.modelRuntime.executeChat({
          workload: 'groupSummary.generate', request: window.build(summary, chunk),
          signal: AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(this.config.requestTimeoutMs)]),
        });
        summary = window.parse(response.text);
      }
      const result: GroupSummaryResult = {
        ...scope, scopeId: key, summary, messageCount: messages.length,
        startAt: messages[0]!.capturedAt, endAt: messages.at(-1)!.capturedAt,
        updatedAt: Date.now(), lastError: null,
      };
      this.shutdown.signal.throwIfAborted();
      stage = 'delivery';
      await deliver(result);
      stage = 'commit';
      await this.storage.run(key, () => this.database.withTransaction(async database => {
        await database.upsert(TABLES.result, [result]);
        await database.remove(TABLES.message, { ...scope, id: { $lte: messages.at(-1)!.id } });
      }));
      return result;
    } catch (error) {
      if (error instanceof GroupSummaryError && ['empty', 'busy', 'access'].includes(error.stage)) throw error;
      const diagnostic = summaryDiagnostic(error, stage);
      this.logger.warn('group=%s operation=summarize diagnostic=%s', key, JSON.stringify(diagnostic));
      await this.database.upsert(TABLES.result, [{ ...scope, scopeId: key, lastError: diagnostic }]);
      throw new GroupSummaryError(String(diagnostic.stage), String(diagnostic.message), { cause: error });
    } finally {
      this.active.delete(key);
      await this.storage.run(key, () => this.trim(this.database, scope));
    }
  }

  private async trim(database: Context['database'], scope: GroupSummaryScope): Promise<void> {
    // A running summary owns its snapshot; new arrivals have a separate bounded queue.
    const watermark = this.active.get(scopeKey(scope)) ?? 0;
    const boundary = await database.get(TABLES.message, { ...scope, id: { $gt: watermark } }, {
      fields: ['id'], sort: { id: 'desc' }, offset: this.config.maxMessages - 1, limit: 1,
    });
    if (boundary[0]) await database.remove(TABLES.message, { ...scope, id: { $gt: watermark, $lt: boundary[0].id } });
  }
}

function formatMessage(row: GroupSummaryMessage): string {
  return `[${new Date(row.capturedAt).toISOString()} ${row.senderName}(${row.senderId})]\n${row.text}${row.media.length ? `\n媒体描述：${JSON.stringify(row.media)}` : ''}`;
}

export function summaryDiagnostic(error: unknown, stage: string): Record<string, unknown> {
  const detail = error instanceof ModelConfigError ? error.toJSON() : serializeModelConfigDiagnostic(error);
  const diagnostic = {
    operation: 'summarize', stage: error instanceof GroupSummaryError ? error.stage : stage,
    message: error instanceof Error ? error.message : String(error), detail,
  };
  return JSON.parse(JSON.stringify(diagnostic, (_key, value) => typeof value === 'string' ? redactAdminLogContent(value) : value));
}
