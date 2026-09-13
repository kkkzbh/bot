import { describe, expect, it, vi } from 'vitest';
vi.mock('koishi', () => ({ h: { image: vi.fn() } }));
import { load } from 'cheerio';
import { parseChaoxingCommand, requiresChaoxingSession } from '../src/plugins/chaoxing/commands.js';
import { renderStudyProgressHtml, summarizeStudyJob } from '../src/plugins/chaoxing/progress-card.js';
import { ChaoxingStudyRunner } from '../src/plugins/chaoxing/study-runner.js';
import type { ChaoxingJob } from '../src/plugins/chaoxing/types.js';

const job = (progress: object = {}, status: ChaoxingJob['status'] = 'running'): ChaoxingJob => ({
  id: 3, ownerKey: 'onebot:1', platform: 'onebot', qqUserId: '1', channelId: '1',
  type: 'study', status, courseQuery: '<img src=x onerror=alert(1)>', courseId: 'course', classId: 'class',
  payloadJson: '{}', progressJson: JSON.stringify(progress), runAfter: 0, createdAt: 0, updatedAt: 1000,
});
const base = { courseName: '课程', chapterIndex: 0, attachmentIndex: 0, completedTasks: 1, skippedTasks: 1 };

describe('study progress card', () => {
  it('shows confirmed task counts without treating skipped exercises or unknown chapters as complete', () => {
    const row = job({ ...base, totalChapters: 2, chapters: [{ index: 0, title: '章节', availability: 'open', checkedAt: 1,
      tasks: [{ type: 'video', required: true, passed: true }, { type: 'workid', required: true, passed: false }, { type: 'read', required: false, passed: false }] }] });
    expect(summarizeStudyJob(row)).toMatchObject({ total: 2, passed: 1, coverageComplete: false });
    const $ = load(renderStudyProgressHtml([row]));
    expect($('tbody tr').eq(3).text()).toContain('章节习题011');
    expect($('.note').text()).toContain('课程总完成率待确认');
  });

  it.each(['queued', 'running', 'waiting_input', 'failed', 'cancelled', 'succeeded'] as const)('renders %s safely and keeps missing statistics unknown', status => {
    const row = job({}, status);
    row.errorMessage = '<script>alert(1)</script>';
    const $ = load(renderStudyProgressHtml([row]));
    expect($('script,img').length).toBe(0);
    expect($('h1').text()).toBe(row.courseQuery);
    expect($('.alert').text()).toBe(row.errorMessage);
    expect($('.metrics').text()).toContain('—');
  });

  it('shows an interrupted inventory as incomplete when paused', () => {
    const $ = load(renderStudyProgressHtml([job({ ...base, phase: 'inventory' }, 'waiting_input')]));
    expect($('.current strong').text()).toBe('课程任务点读取未完成');
  });

  it('routes the progress alias without taking the upstream session lock', () => {
    const command = parseChaoxingCommand('学习通刷课进度')!;
    expect(command).toEqual({ kind: 'study_status' });
    expect(requiresChaoxingSession(command)).toBe(false);
  });

  it('persists the full inventory and only counts a document complete after platform verification', async () => {
    let saved: any;
    const row = job();
    const auth = { cookieJar: {} };
    const chapter = { chapterId: 'chapter', title: '章节' };
    let reads = 0;
    const store = { getJob: vi.fn(async () => row), updateJobProgress: vi.fn(async (_id, progress) => { saved = progress; }), appendJobEvent: vi.fn() };
    const client = {
      getChapterTasks: vi.fn(async () => {
        reads++;
        return { cookieJar: {}, card: { defaults: {}, notOpen: false, faceRequired: false, attachments: [
          { type: 'document', job: true, isPassed: reads >= 3, jobid: 'doc', jtoken: 'token' },
          { type: 'workid', job: true, isPassed: false, jobid: 'work' },
        ] } };
      }),
      completeDocument: vi.fn(async () => ({})),
    };
    const runner = new ChaoxingStudyRunner(
      { getAuthenticatedSession: async () => auth, persistCookies: async () => auth } as any,
      { resolveCourse: async () => ({ name: '课程', classId: 'class' }), listChapters: async () => ({ chapters: [chapter] }) } as any,
      client as any, {} as any, store as any, { requestIntervalMs: 0, playbackRate: 1, maximumReportIntervalMs: 60000 },
    );
    await runner.runStudy(row);
    expect(saved).toMatchObject({ totalChapters: 1, completedTasks: 1, skippedTasks: 1, phase: 'study' });
    expect(saved.chapters[0].tasks).toEqual([
      { type: 'document', required: true, passed: true }, { type: 'workid', required: true, passed: false },
    ]);
    expect(summarizeStudyJob(job(saved))).toMatchObject({ total: 2, passed: 1, coverageComplete: true });
  });
});
