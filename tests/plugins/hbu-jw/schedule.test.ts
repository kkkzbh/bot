import './fixtures.js';
import { describe, expect, it, vi } from 'vitest';
import {
  HbuJwScheduleService,
  buildHbuJwScheduleView,
  calculateHbuJwScheduleGifFrameCount,
  calculateTeachingWeek,
  renderHbuJwScheduleHtml,
  renderHbuJwScheduleImage,
} from '../../../src/plugins/hbu-jw/schedule.js';
import { HbuJwUserError } from '../../../src/plugins/hbu-jw/types.js';
import { cookieJar, createPuppeteerHarness, crowdedSemesterSchedule, extractAtIds, identity, mixedCrowdedSemesterSchedule, thisSemesterSchedule } from './fixtures.js';

describe('hbu-jw schedule module', () => {
  it('calculates teaching weeks from explicit HBU academic calendars', () => {
    expect(calculateTeachingWeek('2025-2026-2-2', Date.UTC(2026, 2, 1))).toBe(1);
    expect(calculateTeachingWeek('2025-2026-2-2', Date.UTC(2026, 2, 8))).toBe(1);
    expect(calculateTeachingWeek('2025-2026-2-2', Date.UTC(2026, 2, 9))).toBe(2);
    expect(calculateTeachingWeek('2025-2026-2-2', Date.UTC(2026, 2, 15))).toBe(2);
    expect(calculateTeachingWeek('2025-2026-2-2', Date.UTC(2026, 2, 16))).toBe(3);
    expect(calculateTeachingWeek('2025-2026-1-1', Date.UTC(2025, 8, 7))).toBe(1);
    expect(calculateTeachingWeek('2025-2026-1-1', Date.UTC(2025, 8, 8))).toBe(1);
    expect(calculateTeachingWeek('2025-2026-1-1', Date.UTC(2025, 8, 14))).toBe(1);
    expect(calculateTeachingWeek('2025-2026-1-1', Date.UTC(2025, 8, 15))).toBe(2);
  });

  it('rejects unsupported academic calendars instead of guessing term starts', () => {
    expect(() => calculateTeachingWeek('2027-2028-1-1', Date.UTC(2027, 8, 1))).toThrow(HbuJwUserError);
    expect(() => calculateTeachingWeek('2027-2028-1-1', Date.UTC(2027, 8, 1))).toThrow(
      '暂未收录 2027-2028 秋 学期校历，无法计算当前教学周。',
    );
  });

  it('filters current-week slots while complete schedule keeps every arranged slot', () => {
    const current = buildHbuJwScheduleView(thisSemesterSchedule(), 'current-week', Date.UTC(2026, 2, 15));
    const complete = buildHbuJwScheduleView(thisSemesterSchedule(), 'full-semester', Date.UTC(2026, 2, 15));

    expect(current.currentWeek).toBe(2);
    expect(current.weekRangeText).toBe('2026-03-09 ~ 2026-03-15');
    expect(current.cells.flatMap((cell) => cell.entries.map((entry) => entry.courseName))).toEqual(['软件工程_01', '软件工程_01']);
    expect(current.renderedCourseCount).toBe(1);
    expect(current.unarrangedCourseCount).toBe(1);
    expect(complete.cells.flatMap((cell) => cell.entries.map((entry) => entry.courseName))).toEqual(['软件工程_01', '软件工程_01', '编译原理_01']);
    expect(complete.renderedCourseCount).toBe(2);
  });

  it('renders crowded cells as frame-selected color blocks without static merged lists', () => {
    const view = buildHbuJwScheduleView(crowdedSemesterSchedule(), 'full-semester', Date.UTC(2026, 2, 15));

    expect(view.cells).toHaveLength(1);
    expect(view.cells[0]).toEqual(expect.objectContaining({
      kind: 'conflict',
      classDay: 1,
      startSection: 3,
      continuingSession: 2,
      sectionText: '3-4节',
    }));
    expect(view.cells[0]?.entries.map((entry) => entry.courseName)).toEqual(['模式识别与机器学习_02', '数字图像处理实验_01']);

    const firstFrame = renderHbuJwScheduleHtml(view, { animationFrameIndex: 0 });
    const secondFrame = renderHbuJwScheduleHtml(view, { animationFrameIndex: 1 });

    expect(firstFrame).toContain('模式识别与机器学习_02');
    expect(firstFrame).not.toContain('数字图像处理实验_01');
    expect(firstFrame).not.toContain('1/2');
    expect(firstFrame).not.toContain('course-badge');
    expect(firstFrame).not.toContain('course-frame');
    expect(firstFrame).not.toContain('course-entry-index');
    expect(firstFrame).not.toContain('course-merged');
    expect(secondFrame).toContain('数字图像处理实验_01');
    expect(secondFrame).not.toContain('模式识别与机器学习_02');
    expect(secondFrame).not.toContain('2/2');
    expect(secondFrame).not.toContain('course-badge');
    expect(secondFrame).not.toContain('course-frame');
  });

  it('calculates gif frame periods for mixed crowded cells', () => {
    const view = buildHbuJwScheduleView(mixedCrowdedSemesterSchedule(), 'full-semester', Date.UTC(2026, 2, 15));

    expect(view.cells.map((cell) => cell.entries.length).filter((count) => count > 1)).toEqual([2, 3]);
    expect(calculateHbuJwScheduleGifFrameCount(view)).toBe(6);
  });

  it('renders the schedule view as a PNG image with course details in the HTML', async () => {
    const { page, puppeteer, getNavigatedHtml } = createPuppeteerHarness();
    const image = await renderHbuJwScheduleImage(
      puppeteer,
      buildHbuJwScheduleView(thisSemesterSchedule(), 'current-week', Date.UTC(2026, 2, 15)),
    );

    expect(String(image)).toContain('image/png');
    expect(getNavigatedHtml()).toContain('河北大学课表 · 第 2 周');
    expect(getNavigatedHtml()).toContain('软件工程_01');
    expect(getNavigatedHtml()).toContain('七一路校区A5座312');
    expect(getNavigatedHtml()).toContain('未安排课程');
    expect(page.screenshot).toHaveBeenCalledWith(expect.objectContaining({ type: 'png' }));
  });

  it('renders the full-semester schedule as a GIF image', async () => {
    const { page, puppeteer } = createPuppeteerHarness();
    const image = await renderHbuJwScheduleImage(
      puppeteer,
      buildHbuJwScheduleView(crowdedSemesterSchedule(), 'full-semester', Date.UTC(2026, 2, 15)),
      'gif',
    );

    expect(String(image)).toContain('image/gif');
    expect(page.screenshot).toHaveBeenCalledTimes(2);
  });

  it('uses the authenticated session to query and render schedules', async () => {
    const ensureAuthenticated = vi.fn(async () => ({
      kind: 'authenticated' as const,
      cookieJar: cookieJar(),
    }));
    const getThisSemesterSchedule = vi.fn(async () => thisSemesterSchedule());
    const { puppeteer } = createPuppeteerHarness();
    const service = new HbuJwScheduleService(
      { ensureAuthenticated },
      { getThisSemesterSchedule },
      puppeteer,
      () => Date.UTC(2026, 2, 15),
    );

    const { reply, contextText } = await service.querySchedule(identity(), 'full-semester');

    expect(extractAtIds(reply)).toEqual(['1405359129']);
    expect(reply).toContainEqual(expect.objectContaining({
      type: 'img', attrs: expect.objectContaining({ src: expect.stringMatching(/^data:image\/gif;base64,/) }),
    }));
    expect(contextText).toContain('软件工程');
    expect(contextText).toContain('七一路校区A5座312');
    expect(contextText).not.toContain('undefined');
    expect(ensureAuthenticated).toHaveBeenCalledWith(identity());
    expect(getThisSemesterSchedule).toHaveBeenCalledWith(cookieJar());
  });

  it('surfaces binding requirements before querying schedules', async () => {
    const ensureAuthenticated = vi.fn(async () => ({
      kind: 'needs_binding' as const,
      reason: '请先发送“教务绑定”。',
    }));
    const getThisSemesterSchedule = vi.fn();
    const { puppeteer } = createPuppeteerHarness();
    const service = new HbuJwScheduleService({ ensureAuthenticated }, { getThisSemesterSchedule }, puppeteer);

    await expect(service.querySchedule(identity(), 'current-week')).rejects.toThrow('请先发送“教务绑定”。');
    expect(getThisSemesterSchedule).not.toHaveBeenCalled();
  });
});
