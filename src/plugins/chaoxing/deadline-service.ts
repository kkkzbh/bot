import { createHash } from 'node:crypto';
import { Logger } from 'koishi';
import { redactAdminLogContent } from '../../shared/log-redaction.js';
import type { ChaoxingAuthService } from './auth-service.js';
import type { ChaoxingCatalogService } from './catalog-service.js';
import type { ChaoxingClient } from './client.js';
import type { ChaoxingTaskStore } from './store.js';
import { ChaoxingProtocolError, type ChaoxingActivity, type ChaoxingCourse, type ChaoxingDeadlineItem, type ChaoxingTaskKind, type ChaoxingTaskRow, type ChaoxingTaskSync, type OwnerIdentity } from './types.js';

export interface ChaoxingNotifierLike {
  send(identity: OwnerIdentity, message: string): Promise<void>;
}

export interface ChaoxingDeadlineRuntimeConfig {
  reminderLeadMs: number;
}

export interface ChaoxingTaskQuery {
  items: ChaoxingTaskRow[];
  updatedAt: number | null;
  warnings: string[];
}

const ALL_TASK_KINDS: readonly ChaoxingTaskKind[] = ['work', 'exam', 'sign'];
const FRESHNESS_MS = 5 * 60_000;
const logger = new Logger('chaoxing-deadline');
export const taskKindLabel = (kind: ChaoxingTaskKind): string => ({ work: '作业', exam: '考试', sign: '签到' })[kind];

export class ChaoxingDeadlineService {
  constructor(
    private readonly authService: ChaoxingAuthService,
    private readonly catalogService: ChaoxingCatalogService,
    private readonly client: ChaoxingClient,
    private readonly store: ChaoxingTaskStore,
    private readonly notifier: ChaoxingNotifierLike,
    private readonly config: ChaoxingDeadlineRuntimeConfig,
    private readonly now: () => number = () => Date.now(),
  ) {}

  async syncIdentity(identity: OwnerIdentity, notify = true, kinds: readonly ChaoxingTaskKind[] = ALL_TASK_KINDS): Promise<void> {
    const states = await Promise.all(kinds.map(kind => this.store.getTaskSync(identity.ownerKey, kind)));
    const due = kinds.filter((_, index) => this.needsSync(states[index] ?? null));
    if (due.length === 0) return;
    let courses: ChaoxingCourse[];
    try {
      courses = (await this.catalogService.listCourses(identity)).filter(course => course.isRetired === 0);
    } catch (error) {
      for (const kind of due) await this.recordFailure(identity, kind, '读取课程', error);
      return;
    }
    for (const kind of due) {
      const previous = await this.store.listTasks(identity.ownerKey, kind);
      let stage = '验证登录';
      let created: ChaoxingTaskRow[];
      try {
        let auth = await this.authService.getAuthenticatedSession(identity);
        const items: ChaoxingDeadlineItem[] = [];
        for (const course of courses) {
          stage = `读取${course.name}的${taskKindLabel(kind)}`;
          if (kind === 'sign') {
            const result = await this.client.getActivities(auth.cookieJar, course);
            auth = await this.authService.persistCookies(auth, result.cookieJar);
            items.push(...result.activities.map(activity => activityDeadline(course, activity)));
          } else {
            const result = await this.client.getAcademicTasks(auth.cookieJar, course, [kind]);
            auth = await this.authService.persistCookies(auth, result.cookieJar);
            items.push(...result.items);
          }
        }
        stage = '保存同步结果';
        created = await this.store.commitTaskSnapshot(identity.ownerKey, auth.credentialVersion, kind, items, sha256, this.now());
        logger.info('task sync completed: owner=%s kind=%s courses=%d items=%d', identity.ownerKey, kind, courses.length, items.length);
      } catch (error) {
        await this.recordFailure(identity, kind, stage, error);
        continue;
      }
      if (notify) {
        if (previous.length > 0 && created.length > 0) {
          const pending = filterPendingTasks(created);
          if (pending.length) {
            await this.notifier.send(identity, `学习通发现 ${pending.length} 个新任务：\n${pending.map(formatTaskLine).join('\n')}`);
            for (const row of pending) await this.store.markTaskNotified(row.id, this.now());
          }
        }
        await this.sendDueReminders(identity, kind);
      }
    }
  }

  async query(identity: OwnerIdentity, kind?: ChaoxingTaskKind): Promise<ChaoxingTaskQuery> {
    const kinds = kind ? [kind] : ALL_TASK_KINDS;
    await this.syncIdentity(identity, false, kinds);
    const states = await Promise.all(kinds.map(value => this.store.getTaskSync(identity.ownerKey, value)));
    const items = (await Promise.all(kinds.map(value => this.store.listTasks(identity.ownerKey, value)))).flat();
    const warnings = kinds.flatMap((value, index) => {
      const state = states[index];
      if (!state?.errorMessage) return [];
      const retry = state.retryAt > this.now() ? `；${formatDate(state.retryAt)} 后重试` : '';
      return [`${taskKindLabel(value)}更新未完成：${state.errorMessage}${retry}`];
    });
    const timestamps = states.map(state => state?.lastSuccessAt ?? null);
    return {
      items: filterPendingTasks(items),
      updatedAt: timestamps.every((value): value is number => value !== null) ? Math.min(...timestamps) : null,
      warnings,
    };
  }

  private needsSync(state: ChaoxingTaskSync | null): boolean {
    if (!state) return true;
    if (state.retryAt > this.now()) return false;
    return state.errorMessage !== null || state.lastSuccessAt === null || this.now() - state.lastSuccessAt >= FRESHNESS_MS;
  }

  private async recordFailure(identity: OwnerIdentity, kind: ChaoxingTaskKind, stage: string, error: unknown): Promise<void> {
    const previous = await this.store.getTaskSync(identity.ownerKey, kind);
    const reason = redactAdminLogContent(error instanceof Error ? error.message : String(error));
    const code = error instanceof ChaoxingProtocolError ? ` [${error.code}]` : '';
    const detail = `${stage}：${reason}${code}`;
    const failures = (previous?.failures ?? 0) + 1;
    const delay = /频繁|429/u.test(reason + code) ? Math.min(4 * 60 * 60_000, 30 * 60_000 * 2 ** Math.min(failures - 1, 3)) : FRESHNESS_MS;
    await this.store.saveTaskSync({ ownerKey: identity.ownerKey, kind, lastSuccessAt: previous?.lastSuccessAt ?? null,
      attemptedAt: this.now(), retryAt: this.now() + delay, failures, errorMessage: detail });
    logger.warn('task sync failed: owner=%s kind=%s reason=%s retryInMinutes=%d', identity.ownerKey, kind, detail, delay / 60_000);
  }

  private async sendDueReminders(identity: OwnerIdentity, kind: ChaoxingTaskKind): Promise<void> {
    const now = this.now();
    const due = filterPendingTasks(await this.store.listTasks(identity.ownerKey, kind)).filter(item =>
      item.endAt != null && item.endAt > now && item.endAt - now <= this.config.reminderLeadMs && item.remindedAt == null,
    );
    if (due.length === 0) return;
    await this.notifier.send(identity, `学习通任务即将截止：\n${due.map(formatTaskLine).join('\n')}`);
    for (const item of due) await this.store.markTaskReminded(item.id, now);
  }
}

function activityDeadline(course: ChaoxingCourse, activity: ChaoxingActivity): ChaoxingDeadlineItem {
  const status = activity.userStatus === 1 ? '已签到' : activity.status === 1 ? '进行中' : '已结束';
  return {
    recordKey: `sign:${course.courseId}:${course.classId}:${activity.activityId}`,
    kind: 'sign', courseId: course.courseId, classId: course.classId, remoteId: activity.activityId,
    courseName: course.name, title: activity.title || '签到', status, startAt: activity.startAt, endAt: activity.endAt,
    score: null, source: activity.raw,
  };
}

export function filterPendingTasks(items: ChaoxingTaskRow[]): ChaoxingTaskRow[] {
  const done = new Set(['已完成', '已批阅', '已交', '待批阅', '已签到', '已结束', '已过期', '已截止']);
  return items.filter(item => !done.has(item.status)).sort((left, right) => (left.endAt ?? Number.MAX_SAFE_INTEGER) - (right.endAt ?? Number.MAX_SAFE_INTEGER));
}

function formatTaskLine(item: Pick<ChaoxingTaskRow, 'kind' | 'courseName' | 'title' | 'status' | 'endAt'>): string {
  const deadline = item.endAt ? ` · 截止 ${formatDate(item.endAt)}` : '';
  return `- [${taskKindLabel(item.kind)}] ${item.courseName} / ${item.title} · ${item.status || '状态未知'}${deadline}`;
}

export function formatDate(value: number): string {
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(value);
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
