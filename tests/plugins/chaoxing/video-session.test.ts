import { expect, it, vi } from 'vitest';
import { ChaoxingClient } from '../../../src/plugins/chaoxing/client.js';
import { ChaoxingRuntimeStoppedError } from '../../../src/plugins/chaoxing/runtime-lifetime.js';
import { ChaoxingStudyRunner } from '../../../src/plugins/chaoxing/study-runner.js';

it.each(['play', 'playing', 'ended'] as const)('sends the explicit %s playback event', async event => {
  let url!: URL;
  const client = new ChaoxingClient({ fetchImpl: async input => { url = new URL(String(input)); return new Response('{"isPassed":false}'); } });
  await client.reportVideoProgress({ cookies: [] }, {
    reportUrl: 'https://mooc1.chaoxing.com/multimedia/log/a', dtoken: 'token', classId: '1', userId: '2',
    event, jobId: '3', objectId: '4', otherInfo: '', playingTime: 60, duration: 60, rt: 1,
    startTime: '', endTime: '', refererUrl: 'https://mooc1.chaoxing.com/', courseEngineInfo: 'false',
  });
  expect(url.searchParams.get('isdrag')).toBe({ play: '3', playing: '0', ended: '4' }[event]);
});

it.each([[0, true], [30, true], [125, true], [0, false], [0, null]] as const)('uses an explicit playback session from cursor %s (platform outcome: %s; null reloads)', async (cursor, accepts) => {
  let elapsed = 0;
  let confirmed = false;
  const reports: any[] = [];
  const row: any = { id: 3, ownerKey: 'onebot:1', platform: 'onebot', qqUserId: '1', channelId: '1', status: 'running', courseId: '1', classId: '2', progressJson: '{}' };
  const auth = { cookieJar: {} };
  const attachment = { type: 'video', job: true, jobid: 'video', objectId: 'object', playTime: cursor, property: {}, otherInfo: '', refererUrl: 'https://example.test' };
  const client = {
    getChapterTasks: async () => ({ cookieJar: {}, card: { defaults: { reportUrl: 'https://example.test', userid: '1', reportTimeInterval: 60 }, attachments: [{ ...attachment, isPassed: confirmed }] } }),
    getVideoStatus: async () => ({ cookieJar: {}, status: { duration: 125, dtoken: 'token' } }),
    reportVideoProgress: async (_jar: unknown, args: any) => {
      reports.push({ event: args.event, playingTime: args.playingTime, elapsed });
      confirmed = accepts === true && args.event === 'ended';
      return { cookieJar: {}, passed: confirmed, response: { isPassed: confirmed } };
    },
  };
  const runner = new ChaoxingStudyRunner(
    { getAuthenticatedSession: async () => auth, persistCookies: async () => auth } as any,
    { resolveCourse: async () => ({ name: '课程', courseId: '1', classId: '2' }), listChapters: async () => ({ chapters: [{ chapterId: 'ch', title: '章节' }] }) } as any,
    client as any, {} as any,
    { getJob: async () => row, updateJobProgress: vi.fn(), appendJobEvent: vi.fn() } as any,
    { requestIntervalMs: 0, playbackRate: 1, maximumReportIntervalMs: 60000 }, () => elapsed,
    async ms => { elapsed += ms; if (accepts === null) runner.stop(); },
  );
  if (accepts === null) {
    await expect(runner.runStudy(row)).rejects.toBeInstanceOf(ChaoxingRuntimeStoppedError);
    expect(reports).toEqual([{ event: 'play', playingTime: 0, elapsed: 0 }]);
    expect(row.status).toBe('running');
    return;
  }
  const result = accepts ? await runner.runStudy(row) : undefined;
  if (!accepts) await expect(runner.runStudy(row)).rejects.toMatchObject({ code: 'video_not_passed' });
  const start = cursor === 125 ? 0 : cursor;
  expect(reports[0]).toEqual({ event: 'play', playingTime: start, elapsed: 0 });
  expect(reports.at(-1)).toEqual({ event: 'ended', playingTime: 125, elapsed: (125 - start) * 1000 });
  if (accepts) expect(result?.completedTasks).toBe(1);
});
