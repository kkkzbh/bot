import './hbu-jw-fixture.js';
import { describe, expect, it, vi } from 'vitest';
import {
  HbuJwExamScheduleService,
  buildHbuJwExamScheduleView,
  renderHbuJwExamScheduleImage,
} from '../src/plugins/hbu-jw/exams.js';
import { cookieJar, createPuppeteerHarness, examPlanEvent, extractAtIds, identity } from './hbu-jw-fixture.js';

describe('hbu-jw exam schedule module', () => {
  it('builds a compact exam table view from fullcalendar events', () => {
    const view = buildHbuJwExamScheduleView([
      examPlanEvent({
        title: '数字图像处理\n09:30-11:00\n七一路校区\n七一路校区A6座\n201\n',
        start: '2026-07-07',
        color: '#6fb3e0',
      }),
      examPlanEvent(),
      examPlanEvent({
        title: '编译原理\n09:30-11:00\n七一路校区\n七一路校区A5座\n101\n',
        start: '2026-07-02',
      }),
    ], new Date('2026-07-01T12:00:00+08:00'));

    expect(view.subtitle).toBe('2025-2026 春 · 共 3 场考试');
    expect(view.nearestExamDateText).toBe('07-02');
    expect(view.totalCount).toBe(3);
    expect(view.upcomingCount).toBe(2);
    expect(view.rows.map((row) => [row.courseName, row.dateText, row.locationText, row.countdownText])).toEqual([
      ['软件工程', '06-29 周一', '七一路校区 A5座 101', '已结束'],
      ['编译原理', '07-02 周四', '七一路校区 A5座 101', '明天'],
      ['数字图像处理', '07-07 周二', '七一路校区 A6座 201', '6 天'],
    ]);
  });

  it('renders the exam schedule view as a PNG image with the core table in the HTML', async () => {
    const { page, puppeteer, getNavigatedHtml } = createPuppeteerHarness();
    const image = await renderHbuJwExamScheduleImage(
      puppeteer,
      buildHbuJwExamScheduleView([
        examPlanEvent(),
        examPlanEvent({
          title: '网络安全基础\n09:30-11:00\n七一路校区\n七一路校区A5座\n201\n',
          start: '2026-07-03',
        }),
      ], new Date('2026-07-01T12:00:00+08:00')),
    );

    expect(String(image)).toContain('image/png');
    expect(getNavigatedHtml()).toContain('河北大学考试安排');
    expect(getNavigatedHtml()).toContain('软件工程');
    expect(getNavigatedHtml()).toContain('网络安全基础');
    expect(getNavigatedHtml()).toContain('<table>');
    expect(page.screenshot).toHaveBeenCalledWith(expect.objectContaining({ type: 'png' }));
  });

  it('uses the authenticated session to query and render exam schedule', async () => {
    const ensureAuthenticated = vi.fn(async () => ({
      kind: 'authenticated' as const,
      cookieJar: cookieJar(),
    }));
    const getExamSchedule = vi.fn(async () => [examPlanEvent()]);
    const { puppeteer } = createPuppeteerHarness();
    const service = new HbuJwExamScheduleService(
      { ensureAuthenticated },
      { getExamSchedule },
      puppeteer,
      () => new Date('2026-07-01T12:00:00+08:00'),
    );

    const { reply } = await service.queryExamSchedule(identity());

    expect(extractAtIds(reply)).toEqual(['1405359129']);
    expect(reply).toContainEqual(expect.objectContaining({
      type: 'img', attrs: expect.objectContaining({ src: expect.stringMatching(/^data:image\/png;base64,/) }),
    }));
    expect(ensureAuthenticated).toHaveBeenCalledWith(identity());
    expect(getExamSchedule).toHaveBeenCalledWith(cookieJar());
  });

  it('surfaces binding requirements before querying exam schedule', async () => {
    const ensureAuthenticated = vi.fn(async () => ({
      kind: 'needs_binding' as const,
      reason: '请先发送“教务绑定”。',
    }));
    const getExamSchedule = vi.fn();
    const { puppeteer } = createPuppeteerHarness();
    const service = new HbuJwExamScheduleService({ ensureAuthenticated }, { getExamSchedule }, puppeteer);

    await expect(service.queryExamSchedule(identity())).rejects.toThrow('请先发送“教务绑定”。');
    expect(getExamSchedule).not.toHaveBeenCalled();
  });
});
