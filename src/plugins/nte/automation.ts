import { createHash } from 'node:crypto';
import type { Context } from 'koishi';
import { parseExpression } from 'cron-parser';
import { redactAdminLogContent } from '../../shared/log-redaction.js';
import { errorDiagnostic } from './errors.js';
import { nteTransaction } from './store.js';
import type { NteAccountInfo, NteAnnouncement, NteCode, NteQueryResult, NteSignResult } from './contracts.js';

export type NteSubscriptionKind = 'auto_sign' | 'stamina' | 'news' | 'codes';
export interface NteDestination {
  ownerKey: string;
  platform: string;
  selfId: string;
  userId: string;
  channelId: string;
  guildId: string;
  isDirect: boolean;
}
interface SubscriptionState {
  seen?: string[];
  roleUid?: string;
  high?: string[];
  threshold?: number;
}
export interface NteSubscription extends NteDestination {
  id: number;
  key: string;
  kind: NteSubscriptionKind;
  enabled: boolean;
  state: SubscriptionState;
  nextAt: number;
  enabledAt: number;
  lastError: string;
}
interface NteReminderDestination extends NteDestination {
  id: number;
  key: string;
}
interface NteAutomationEvent {
  id: number;
  key: string;
  subscriptionId: number;
  status: 'sending' | 'sent' | 'uncertain';
  message: string;
  error: string;
  createdAt: number;
}
declare module 'koishi' {
  interface Tables {
    nte_subscription: NteSubscription;
    nte_automation_event: NteAutomationEvent;
    nte_reminder_destination: NteReminderDestination;
  }
}

export interface NteAutomationAccounts {
  getAccount(ownerKey: string): Promise<NteAccountInfo | null>;
  query(ownerKey: string, kind: 'home'): Promise<NteQueryResult>;
  sign(ownerKey: string): Promise<NteSignResult[]>;
}
export interface NteAutomationContent {
  announcements(): Promise<NteAnnouncement[]>;
  codes(): Promise<NteCode[]>;
}
export interface NteAutomationOptions {
  pollIntervalMs: number;
  autoSignCron: string;
  timezone: string;
  now?: () => number;
  deliver(destination: NteSubscription, text: string): Promise<void>;
  available(destination: NteDestination): boolean;
}

export const NTE_SUBSCRIPTION_LABELS: Record<NteSubscriptionKind, string> = {
  auto_sign: '自动签到', stamina: '体力提醒', news: '公告订阅', codes: '兑换码订阅',
};

/** Owns domain subscriptions, their source cursors and send receipts across restarts. */
export class NteAutomation {
  private stopped = false;
  private tail: Promise<unknown> = Promise.resolve();
  private readonly now: () => number;

  constructor(
    private readonly ctx: Context,
    private readonly accounts: NteAutomationAccounts,
    private readonly content: NteAutomationContent,
    private readonly options: NteAutomationOptions,
  ) {
    this.now = options.now ?? Date.now;
    parseExpression(options.autoSignCron, { currentDate: this.now(), tz: options.timezone });
    ctx.model.extend('nte_subscription', {
      id: 'unsigned', key: 'string', ownerKey: 'string', platform: 'string', selfId: 'string',
      userId: 'string', channelId: 'string', guildId: 'string', isDirect: 'boolean',
      kind: 'string', enabled: 'boolean', state: 'json', nextAt: 'double', enabledAt: 'double', lastError: 'text',
    }, { autoInc: true, unique: ['key'] });
    ctx.model.extend('nte_automation_event', {
      id: 'unsigned', key: 'string', subscriptionId: 'unsigned', status: 'string',
      message: 'text', error: 'text', createdAt: 'double',
    }, { autoInc: true, unique: ['key'] });
    ctx.model.extend('nte_reminder_destination', {
      id: 'unsigned', key: 'string', ownerKey: 'string', platform: 'string', selfId: 'string',
      userId: 'string', channelId: 'string', guildId: 'string', isDirect: 'boolean',
    }, { autoInc: true, unique: ['key'] });
  }

  private exclusive<T>(run: () => Promise<T>): Promise<T> {
    if (this.stopped) return Promise.reject(new Error('异环任务正在停止，请稍后重试。'));
    const result = this.tail.then(run);
    this.tail = result.catch(() => undefined);
    return result;
  }

  async list(destination: NteDestination): Promise<NteSubscription[]> {
    return this.ctx.database.get('nte_subscription', {
      platform: destination.platform, selfId: destination.selfId,
      $or: [
        { ownerKey: destination.ownerKey, $or: [{ kind: 'auto_sign' }, { kind: 'stamina' }] },
        { channelId: destination.channelId, isDirect: destination.isDirect, $or: [{ kind: 'news' }, { kind: 'codes' }],
          ...(destination.isDirect ? { ownerKey: destination.ownerKey } : {}) },
      ],
    });
  }

  async reminderDestination(source: NteDestination): Promise<NteDestination> {
    const [saved] = await this.ctx.database.get('nte_reminder_destination', { key: reminderKey(source) });
    return saved ? { ownerKey: saved.ownerKey, platform: saved.platform, selfId: saved.selfId, userId: saved.userId,
      channelId: saved.channelId, guildId: saved.guildId, isDirect: saved.isDirect } : privateDestination(source);
  }

  /** Routing changes retain job identity, schedules, threshold episodes and delivery receipts. */
  setReminderDestination(destination: NteDestination): Promise<void> {
    return this.exclusive(async () => {
      const key = reminderKey(destination);
      await nteTransaction(this.ctx.database, async database => {
        const [saved] = await database.get('nte_reminder_destination', { key });
        if (saved) await database.set('nte_reminder_destination', { id: saved.id }, destination);
        else await database.create('nte_reminder_destination', { ...destination, key });
        await database.set('nte_subscription', {
          ownerKey: destination.ownerKey, platform: destination.platform, selfId: destination.selfId,
          $or: [{ kind: 'auto_sign' }, { kind: 'stamina' }],
        }, destination);
      });
    });
  }

  async failures(subscriptionIds: number[]): Promise<NteAutomationEvent[]> {
    if (!subscriptionIds.length) return [];
    return this.ctx.database.get('nte_automation_event', {
      subscriptionId: { $in: subscriptionIds }, $or: [{ status: 'sending' }, { status: 'uncertain' }],
    }, { sort: { createdAt: 'desc' }, limit: 10 });
  }

  set(destination: NteDestination, kind: NteSubscriptionKind, enabled: boolean, threshold = 90): Promise<void> {
    return this.exclusive(() => this.configureSubscription(destination, kind, enabled, threshold));
  }

  /** Confirming a binding enables daily signing and completes the first run in the command reply. */
  signAfterBinding(destination: NteDestination): Promise<NteSignResult[]> {
    return this.exclusive(async () => {
      await this.configureSubscription(destination, 'auto_sign', true);
      const key = subscriptionKey(destination, 'auto_sign');
      // A stopped process leaves this job due so the next poll can finish the first run.
      await nteTransaction(this.ctx.database, database => database.set('nte_subscription', { key }, { nextAt: this.now(), lastError: '' }));
      const results = await this.accounts.sign(destination.ownerKey);
      await nteTransaction(this.ctx.database, database => database.set('nte_subscription', { key }, {
        nextAt: this.nextSign(this.now()), lastError: formatSignResults(results.filter(result => result.status === 'failed')),
      }));
      return results;
    });
  }

  private async configureSubscription(destination: NteDestination, kind: NteSubscriptionKind, enabled: boolean, threshold = 90): Promise<void> {
    if (!Number.isInteger(threshold) || threshold < 1 || threshold > 100) throw new Error('体力提醒阈值需为 1 到 100 的整数百分比。');
    if (enabled && !isPublic(kind) && !await this.accounts.getAccount(destination.ownerKey)) {
      throw new Error('请先发送“异环绑定”完成账号绑定。');
    }
    const key = subscriptionKey(destination, kind);
    const [existing] = await this.ctx.database.get('nte_subscription', { key });
    if (!enabled) {
      if (existing) await nteTransaction(this.ctx.database, database => database.set('nte_subscription', { id: existing.id }, { enabled: false, lastError: '' }));
      return;
    }
    if (existing?.enabled && (kind !== 'stamina' || existing.state.threshold === threshold)) return;
    const state: SubscriptionState = kind === 'stamina' ? { threshold, high: [] } : {};
    // Baseline at subscription time keeps old announcements out of the first delivery.
    if (kind === 'news') state.seen = (await this.content.announcements()).map(item => item.id);
    if (kind === 'codes') state.seen = (await this.content.codes()).filter(item => item.status === 'announced').map(codeKey);
    const now = this.now();
    const target = isPublic(kind) ? destination : await this.reminderDestination(destination);
    const value = { ...target, key, kind, enabled: true, state, enabledAt: now,
      nextAt: kind === 'auto_sign' ? this.nextSign(now) : now, lastError: '' };
    if (existing) await nteTransaction(this.ctx.database, database => database.set('nte_subscription', { id: existing.id }, value));
    else await nteTransaction(this.ctx.database, database => database.create('nte_subscription', value));
  }

  /** Cancel account work before unlinking, serialized against any current poll/send. */
  removeAccountTasks(ownerKey: string): Promise<void> {
    return this.exclusive(async () => {
      await nteTransaction(this.ctx.database, async database => {
        await database.set('nte_subscription', { ownerKey, $or: [{ kind: 'auto_sign' }, { kind: 'stamina' }] }, { enabled: false, state: {}, lastError: '' });
        await database.remove('nte_reminder_destination', { ownerKey });
      });
    });
  }

  tick(): Promise<void> {
    return this.exclusive(async () => {
      const now = this.now();
      await nteTransaction(this.ctx.database, database => database.remove('nte_automation_event', { status: 'sent', createdAt: { $lt: now - 90 * 86_400_000 } }));
      const rows = await this.ctx.database.get('nte_subscription', { enabled: true, nextAt: { $lte: now } });
      for (const row of rows) {
        if (this.stopped) break;
        if (!this.options.available(row)) {
          await nteTransaction(this.ctx.database, database => database.set('nte_subscription', { id: row.id }, { nextAt: now + this.options.pollIntervalMs, lastError: '当前会话或机器人不可用，任务暂停执行。' }));
          continue;
        }
        try {
          await this.process(row, now);
          await nteTransaction(this.ctx.database, database => database.set('nte_subscription', { id: row.id }, {
            state: row.state, nextAt: row.kind === 'auto_sign' ? this.nextSign(now) : now + this.options.pollIntervalMs,
            lastError: '',
          }));
        } catch (error) {
          const detail = errorDiagnostic(error);
          await nteTransaction(this.ctx.database, database => database.set('nte_subscription', { id: row.id }, {
            nextAt: row.kind === 'auto_sign' ? this.nextSign(now) : now + this.options.pollIntervalMs,
            lastError: detail,
          }));
          this.ctx.logger('nte').warn('任务失败 kind=%s subscription=%s reason=%s', row.kind, row.id, detail);
        }
      }
    });
  }

  private nextSign(now: number): number {
    return parseExpression(this.options.autoSignCron, { currentDate: now, tz: this.options.timezone }).next().getTime();
  }

  private async process(row: NteSubscription, now: number): Promise<void> {
    if (row.kind === 'auto_sign') {
      const account = await this.accounts.getAccount(row.ownerKey);
      if (!account) throw new Error('账号已解绑，请重新绑定后开启自动签到。');
      const results = await this.accounts.sign(row.ownerKey);
      const date = localDate(now, this.options.timezone);
      const text = `异环自动签到 · ${account.role.nickname}\n${formatSignResults(results)}`;
      await this.deliver(row, `sign:${account.role.uid}:${date}`, text, now);
      const failures = results.filter(result => result.status === 'failed');
      if (failures.length) throw new Error(formatSignResults(failures));
      return;
    }
    if (row.kind === 'stamina') {
      const result = await this.accounts.query(row.ownerKey, 'home');
      if (Array.isArray(result.data)) throw new Error('体力查询返回格式错误。');
      const sample = staminaSample(result.data, row.state.threshold ?? 90);
      const previous = row.state.roleUid === result.role.uid ? row.state.high ?? [] : [];
      const newlyHigh = sample.filter(item => item.high && !previous.includes(item.key));
      // The threshold transition and its send attempt are committed together before delivery.
      // An omitted resource is unknown and cannot reset a previously observed threshold episode.
      const high = new Set(previous);
      for (const item of sample) item.high ? high.add(item.key) : high.delete(item.key);
      row.state = { ...row.state, roleUid: result.role.uid, high: [...high] };
      if (newlyHigh.length) {
        const message = `异环体力提醒 · ${result.role.nickname}\n${newlyHigh.map(item => `${item.label} ${item.value}/${item.max}`).join('\n')}\n达到设置的 ${row.state.threshold ?? 90}% 阈值。`;
        await this.deliver(row, `stamina:${result.role.uid}:${now}`, message, now);
      }
      return;
    }
    const seen = new Set(row.state.seen ?? []);
    if (row.kind === 'news') {
      const news = await this.content.announcements();
      for (const item of [...news].sort((a, b) => a.publishedAt - b.publishedAt)) {
        if (seen.has(item.id) || item.publishedAt < row.enabledAt) continue;
        seen.add(item.id);
        row.state = { seen: [...seen].slice(-400) };
        await this.deliver(row, `news:${item.id}`, `异环公告\n${item.title}\n${item.url}`, now);
      }
    } else {
      const codes = await this.content.codes();
      for (const item of codes) {
        if (item.status !== 'announced' || item.expiresAt === null || item.expiresAt <= now || seen.has(codeKey(item))) continue;
        seen.add(codeKey(item));
        row.state = { seen: [...seen].slice(-400) };
        await this.deliver(row, `code:${codeKey(item)}`, `异环兑换码\n${item.code}\n${item.rewards}\n截止：${formatDate(item.expiresAt)}\n${item.sourceUrl}`, now);
      }
    }
    row.state = { seen: [...seen].slice(-400) };
  }

  private async deliver(row: NteSubscription, eventId: string, message: string, now: number): Promise<void> {
    const key = digest(`${row.key}:${eventId}`);
    const [previous] = await this.ctx.database.get('nte_automation_event', { key });
    if (previous) return;
    if (this.stopped) throw new Error('异环任务已停止。');
    const event = await nteTransaction(this.ctx.database, async database => {
      await database.set('nte_subscription', { id: row.id }, { state: row.state });
      return database.create('nte_automation_event', {
        key, subscriptionId: row.id, status: 'sending', message, error: '', createdAt: now,
      });
    });
    try {
      await this.options.deliver(row, message);
      await nteTransaction(this.ctx.database, database => database.set('nte_automation_event', { id: event.id }, { status: 'sent' }));
    } catch (error) {
      const detail = redactAdminLogContent(error instanceof Error ? error.message : String(error));
      await nteTransaction(this.ctx.database, database => database.set('nte_automation_event', { id: event.id }, { status: 'uncertain', error: detail }));
      throw new Error(`通知发送结果未确认：${detail}`);
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.tail;
  }
}

function digest(text: string): string { return createHash('sha256').update(text).digest('hex'); }
function isPublic(kind: NteSubscriptionKind): boolean { return kind === 'news' || kind === 'codes'; }
export function privateDestination(source: NteDestination): NteDestination {
  return { ...source, channelId: `private:${source.userId}`, guildId: '', isDirect: true };
}
function reminderKey(destination: NteDestination): string {
  return digest(JSON.stringify([destination.platform, destination.selfId, destination.ownerKey]));
}
function subscriptionKey(destination: NteDestination, kind: NteSubscriptionKind): string {
  const identity = isPublic(kind) ? destination : privateDestination(destination);
  return digest(JSON.stringify([identity.platform, identity.selfId, identity.channelId, identity.isDirect,
    isPublic(kind) && !identity.isDirect ? 'group' : identity.ownerKey, kind]));
}
function codeKey(code: NteCode): string { return `${code.region}:${code.code}`; }
function localDate(now: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
export function formatDate(time: number): string {
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short', hour12: false }).format(time);
}
export function formatSignResults(results: NteSignResult[]): string {
  return results.map(result => `${result.kind === 'community' ? '社区' : '游戏'}：${result.status === 'already_done' ? '今日已签到' : result.status === 'ok' ? '签到成功' : '签到失败'}${result.message ? ` · ${result.message}` : ''}`).join('\n');
}
export function staminaSample(data: Record<string, unknown>, threshold: number) {
  return [
    { key: 'stamina', label: '本性像素', value: data.staminaValue, max: data.staminaMaxValue },
    { key: 'city', label: '都市活力', value: data.citystaminaValue, max: data.citystaminaMaxValue },
  ].flatMap(item => {
    if (typeof item.value !== 'number' || !Number.isFinite(item.value) || item.value < 0
      || typeof item.max !== 'number' || !Number.isFinite(item.max) || item.max <= 0) return [];
    return [{ ...item, value: item.value, max: item.max, high: item.value / item.max * 100 >= threshold }];
  });
}
