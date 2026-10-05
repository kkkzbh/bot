import { describe, expect, it } from 'vitest';
vi.mock('koishi', async () => (await import('node:module')).createRequire(import.meta.url)('koishi'));
import { parseAssignments } from '../../../src/plugins/chaoxing/client.js';

const course = { courseId: '100', classId: '200', name: '课程' };
const at = Date.parse('2026-09-27T10:00:00+08:00');

describe('assignment list data', () => {
  it('reads the official status independently of title and resolves the remaining deadline against response time', () => {
    const items = parseAssignments(`<ul class="task-list"><li data="/task?workId=123"><p class="overHidden2">已完成部分的复习作业</p><p class="status">未交</p><div class="time notOver">剩余2小时30分钟</div></li></ul>`, course, at);
    expect(items[0]).toMatchObject({ status: '未交', endAt: at + 150 * 60_000 });
  });

  it('does not mistake a date in an assignment title for its deadline', () => {
    const items = parseAssignments('<ul class="task-list"><li data="/task?workId=1"><p class="overHidden2">2026-09-01 课堂练习</p><p class="status">未交</p></li></ul>', course, at);
    expect(items[0]?.endAt).toBeNull();
  });
});

import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { vi } from 'vitest';
import type { Context } from 'koishi';
import { ChaoxingClient } from '../../../src/plugins/chaoxing/client.js';
import { ChaoxingDeadlineService } from '../../../src/plugins/chaoxing/deadline-service.js';
import { ChaoxingTaskStore, ensureChaoxingTables } from '../../../src/plugins/chaoxing/store.js';
import { ChaoxingProtocolError, type ChaoxingDeadlineItem, type ChaoxingTaskRow } from '../../../src/plugins/chaoxing/types.js';

const require = createRequire(import.meta.url);
const identity = { ownerKey: 'onebot:test', platform: 'onebot', qqUserId: 'test', channelId: 'test' };
const fullCourse = { ...course, cpi: '300', className: '', teacherName: '', schoolName: '', imageUrl: '', state: 1, isRetired: 0 };
const task = (title: string): ChaoxingDeadlineItem => ({ recordKey: `work:100:200:${title}`, kind: 'work', courseId: '100', classId: '200', remoteId: title, courseName: '课程', title, status: '未交', endAt: at + 3_600_000, source: {} });

const test = it.extend<{ database: { ctx: Context; store: ChaoxingTaskStore } }>({
  database: async ({}, use) => {
    await mkdir('.runtime/tmp', { recursive: true });
    const directory = await mkdtemp(join(process.cwd(), '.runtime/tmp/chaoxing-query-test-'));
    const ctx = new (require('koishi').Context)() as Context;
    ctx.plugin(require('@koishijs/plugin-database-sqlite').default, { path: join(directory, 'tasks.db') });
    try {
      await ctx.start();
      ensureChaoxingTables(ctx);
      await (ctx.model as unknown as { prepared(): Promise<void> }).prepared();
      await use({ ctx, store: new ChaoxingTaskStore(ctx.database as never) });
    } finally { await ctx.stop(); await rm(directory, { recursive: true, force: true }); }
  },
});

function serviceFixture(store: ChaoxingTaskStore) {
  let now = at;
  const auth = { ownerKey: identity.ownerKey, credentialVersion: 1, cookieJar: { cookies: [] } };
  const getAcademicTasks = vi.fn(async (_jar: unknown, _course: unknown, kinds: readonly string[]) => ({ items: kinds.includes('work') ? [task('新增作业')] : [], cookieJar: auth.cookieJar }));
  const getActivities = vi.fn(async () => ({ activities: [], cookieJar: auth.cookieJar }));
  const send = vi.fn();
  const service = new ChaoxingDeadlineService({ getAuthenticatedSession: async () => auth, persistCookies: async () => auth } as never,
    { listCourses: async () => [fullCourse] } as never, { getAcademicTasks, getActivities } as never, store, { send },
    { reminderLeadMs: 86_400_000 }, () => now);
  return { service, getAcademicTasks, getActivities, send, advance: (ms: number) => { now += ms; } };
}

describe('task synchronization', () => {
  test('refreshes an old snapshot, keeps a fresh snapshot, and does not send reminders during a query', async ({ database: { store } }) => {
    await store.commitTaskSnapshot(identity.ownerKey, 1, 'work', [task('旧作业')], value => value, at - 3_600_000);
    const f = serviceFixture(store);
    const result = await f.service.query(identity, 'work');
    expect(result.items.map(item => item.title)).toEqual(['新增作业']);
    expect(result).toMatchObject({ updatedAt: at, warnings: [] });
    await f.service.query(identity, 'work');
    expect(f.getAcademicTasks).toHaveBeenCalledTimes(1);
    expect(f.getActivities).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
  });

  test('remembers successful empty snapshots across service instances', async ({ database: { store } }) => {
    await store.commitTaskSnapshot(identity.ownerKey, 1, 'work', [task('旧作业')], value => value, at - 300_000);
    const f = serviceFixture(store);
    f.getAcademicTasks.mockResolvedValue({ items: [], cookieJar: { cookies: [] } });
    await f.service.query(identity, 'work');
    const next = serviceFixture(store);
    expect(await next.service.query(identity, 'work')).toMatchObject({ items: [], updatedAt: at, warnings: [] });
    expect(next.getAcademicTasks).not.toHaveBeenCalled();
    next.advance(300_001);
    expect((await next.service.query(identity, 'work')).items).toHaveLength(1);
  });

  test('replaces a complete snapshot by identity even when timestamps are equal', async ({ database: { store } }) => {
    await store.commitTaskSnapshot(identity.ownerKey, 1, 'work', [task('旧作业')], value => value, at);
    await store.commitTaskSnapshot(identity.ownerKey, 1, 'work', [task('新作业')], value => value, at);
    expect((await store.listTasks(identity.ownerKey, 'work')).map(item => item.title)).toEqual(['新作业']);
  });

  test('commits work independently when exams fail and reports the failed stage and provider code', async ({ database: { store } }) => {
    const f = serviceFixture(store);
    f.getAcademicTasks.mockImplementation(async (_jar, _course, kinds) => {
      if (kinds.includes('exam')) throw new ChaoxingProtocolError('exams_http_502', '学习通请求失败（502）。');
      return { items: [task('新增作业')], cookieJar: { cookies: [] } };
    });
    const result = await f.service.query(identity);
    expect(result.items.map(item => item.title)).toEqual(['新增作业']);
    expect(result.warnings).toEqual(['考试更新未完成：读取课程的考试：学习通请求失败（502）。 [exams_http_502]；09/27 10:05 后重试']);
    expect(result.updatedAt).toBeNull();
    expect((await store.getTaskSync(identity.ownerKey, 'work'))?.lastSuccessAt).toBe(at);
  });

  test('retains the last complete snapshot with a visible warning and persists rate-limit cooldown across reloads', async ({ database: { store } }) => {
    await store.commitTaskSnapshot(identity.ownerKey, 1, 'work', [task('旧作业')], value => value, at - 3_600_000);
    const f = serviceFixture(store);
    f.getAcademicTasks.mockRejectedValue(new ChaoxingProtocolError('assignments_http_429', '请勿频繁操作（429）。'));
    const result = await f.service.query(identity, 'work');
    expect(result.items.map(item => item.title)).toEqual(['旧作业']);
    expect(result.warnings[0]).toContain('429');
    expect(result.updatedAt).toBe(at - 3_600_000);
    const next = serviceFixture(store);
    await next.service.query(identity, 'work');
    expect(next.getAcademicTasks).not.toHaveBeenCalled();
    next.advance(30 * 60_000);
    expect((await next.service.query(identity, 'work')).warnings).toEqual([]);
  });

  test('rolls back an interrupted snapshot and leaves other identities untouched', async ({ database: { store, ctx } }) => {
    await store.commitTaskSnapshot(identity.ownerKey, 1, 'work', [task('旧作业')], value => value, at - 1);
    await store.commitTaskSnapshot('onebot:other', 1, 'work', [task('其他人的作业')], value => value, at - 1);
    let count = 0;
    await expect(store.commitTaskSnapshot(identity.ownerKey, 1, 'work', [task('作业1'), task('作业2')], value => {
      if (++count === 2) throw new Error('write interrupted');
      return value;
    }, at)).rejects.toThrow('write interrupted');
    expect((await store.listTasks(identity.ownerKey)).map(item => item.title)).toEqual(['旧作业']);
    expect((await store.getTaskSync(identity.ownerKey, 'work'))?.lastSuccessAt).toBe(at - 1);
    expect((await ctx.database.get('chaoxing_task_item', { ownerKey: 'onebot:other' })).map(item => item.title)).toEqual(['其他人的作业']);
  });
});

describe('official list pagination', () => {
  const navigation = '<input id="enc" value="e"><input id="t" value="t"><input id="workEnc" value="w"><li dataname="zy"><a data-url="https://mooc1.chaoxing.com/mooc2/work/list"></a></li>';
  it('collects all pages in order, using the server clock for countdowns', async () => {
    const requests: number[] = [];
    const client = new ChaoxingClient({ fetchImpl: (async input => {
      const url = new URL(String(input));
      if (url.pathname === '/visit/stucoursemiddle') return new Response(navigation);
      const page = Number(url.searchParams.get('pageNum'));
      requests.push(page);
      return new Response(`<div class="work-progress-box">0/2</div><script>$("#page").paging({nowPage: ${page}, pageNum: 2, callback: function(num) {}});</script><ul class="task-list"><li data="/task?workId=${page}"><p class="overHidden2">同名作业</p><p class="status">未交</p><div class="time">剩余2小时</div></li></ul>`, { headers: { date: new Date(at).toUTCString() } });
    }) as typeof fetch });
    const result = await client.getAcademicTasks({ cookies: [] }, fullCourse, ['work']);
    expect(requests).toEqual([1, 2]);
    expect(result.items.map(item => item.remoteId)).toEqual(['1', '2']);
    expect(result.items.map(item => item.endAt)).toEqual([at + 7_200_000, at + 7_200_000]);
  });

  it('rejects a silently truncated page instead of accepting an incomplete snapshot', async () => {
    const client = new ChaoxingClient({ fetchImpl: (async input => new Response(new URL(String(input)).pathname === '/visit/stucoursemiddle' ? navigation : '<div class="work-progress-box">0/2</div><ul class="task-list"><li data="/task?workId=1"><p class="overHidden2">作业</p><p class="status">未交</p></li></ul>')) as typeof fetch });
    await expect(client.getAcademicTasks({ cookies: [] }, fullCourse, ['work'])).rejects.toMatchObject({ code: 'work_list_incomplete' });
  });

  it('spaces requests across concurrent callers at the HTTP boundary', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(at);
    try {
      const starts: number[] = [];
      const client = new ChaoxingClient({ requestIntervalMs: 1200, fetchImpl: (async () => {
        starts.push(Date.now());
        return new Response(JSON.stringify({ result: 1, channelList: [] }));
      }) as typeof fetch });
      const requests = Promise.all([client.getCourses({ cookies: [] }), client.getCourses({ cookies: [] })]);
      await vi.runAllTimersAsync();
      await requests;
      expect(starts).toEqual([at, at + 1200]);
    } finally { vi.useRealTimers(); }
  });
});

import { load } from 'cheerio';
import { buildTaskCard, queryCardText, renderQueryCardHtml } from '../../../src/plugins/chaoxing/query-card.js';

describe('query cards', () => {
  it('renders every item across pages and escapes upstream text', () => {
    const items: ChaoxingTaskRow[] = Array.from({ length: 33 }, (_, id) => ({ ...task(`<script>${id}</script>`), id,
      ownerKey: identity.ownerKey, credentialVersion: 1, sourceJson: '{}', sourceHash: '', firstSeenAt: at, lastSeenAt: at, createdAt: at, updatedAt: at }));
    const view = buildTaskCard({ items, updatedAt: at, warnings: [] }, '学习通作业', at);
    const pages = renderQueryCardHtml(view).map(html => load(html));
    expect(pages).toHaveLength(5);
    expect(pages.flatMap($ => $('.row h2').map((_, el) => $(el).text()).get())).toEqual(items.map(item => item.title));
    expect(pages.every($ => $('script').length === 0)).toBe(true);
    expect(queryCardText(view)).toContain('<script>32</script>');
  });

  it('distinguishes a failed empty query from a confirmed empty list', () => {
    const view = buildTaskCard({ items: [], updatedAt: null, warnings: ['考试更新未完成：HTTP 502'] }, '学习通考试', at);
    const $ = load(renderQueryCardHtml(view)[0]!);
    expect($('.empty').text()).toBe('暂时无法确认完整待办，请稍后查询。');
    expect($('.warning').text()).toContain('HTTP 502');
    expect($('footer').text()).toContain('尚无完整同步记录');
    expect($('.metric b').map((_, element) => $(element).text()).get()).toEqual(['—', '—', '—']);
  });
});
