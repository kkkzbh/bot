import { expect, it, vi } from 'vitest';
import { parseTaskCard } from '../../../src/plugins/chaoxing/client.js';
import { ChaoxingStudyRunner } from '../../../src/plugins/chaoxing/study-runner.js';

function readCard(fields: Record<string, unknown>) {
  return parseTaskCard(`<script>mArg = ${JSON.stringify({
    defaults: { fid: '1', userid: '2', cpi: '3', knowledgeid: '4' },
    attachments: [{ type: 'read', property: { module: 'insertreadV2' }, ...fields }],
  })};</script>`);
}

it.each([
  [{ jobid: 'read-1', job: true }, false],
  [{ jobid: 'read-1' }, true],
  [{ jobid: 'read-1', job: false }, true],
  [{}, false],
])('reads completion from the reading module task contract: %j', (fields, passed) => {
  expect(readCard(fields).attachments[0]?.isPassed).toBe(passed);
});

it.each(['new', 'resumed', 'rejected'] as const)('verifies and counts a %s reading task', async mode => {
  let completed = mode === 'resumed';
  const job: any = { id: 3, ownerKey: 'onebot:1', platform: 'onebot', qqUserId: '1', channelId: '1',
    status: 'running', courseId: '1', classId: '2', progressJson: '{}' };
  if (mode === 'resumed') job.progressJson = JSON.stringify({
    chapterIndex: 0, attachmentIndex: 0, completedTasks: 0, skippedTasks: 0,
    chapters: [{ index: 0, title: '阅读', availability: 'open', checkedAt: 1,
      tasks: [{ type: 'read', required: true, passed: false }] }],
  });
  const completeRead = vi.fn(async () => { completed = mode !== 'rejected'; return { cookies: [] }; });
  const auth = { cookieJar: { cookies: [] } };
  const runner = new ChaoxingStudyRunner(
    { getAuthenticatedSession: async () => auth, persistCookies: async () => auth } as any,
    { resolveCourse: async () => ({ name: '课程', courseId: '1', classId: '2' }),
      listChapters: async () => ({ chapters: [{ chapterId: '4', title: '阅读', courseOrigin: 'https://mooc1.chaoxing.com' }] }) } as any,
    { getChapterTasks: async () => ({ cookieJar: auth.cookieJar, card: readCard({
      jobid: 'read-1', jtoken: 'test-token', ...(completed ? {} : { job: true }),
    }) }), completeRead } as any,
    {} as any,
    { getJob: async () => job, updateJobProgress: vi.fn(), appendJobEvent: vi.fn() } as any,
    { requestIntervalMs: 0, playbackRate: 1, maximumReportIntervalMs: 60000 },
  );
  if (mode === 'rejected') {
    await expect(runner.runStudy(job)).rejects.toMatchObject({ code: 'task_not_passed' });
  } else {
    const progress = await runner.runStudy(job);
    expect(progress.completedTasks).toBe(1);
    expect(progress.chapters?.[0]?.tasks).toEqual([{ type: 'read', required: true, passed: true }]);
    expect(progress.chapterIndex).toBe(1);
  }
  expect(completeRead).toHaveBeenCalledTimes(mode === 'resumed' ? 0 : 1);
});
