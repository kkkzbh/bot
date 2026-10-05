import './fixtures.js';
import { describe, expect, it, vi } from 'vitest';
import {
  HbuJwAcademicCache
} from '../../../src/plugins/hbu-jw/academic-cache.js';
import {
  HbuJwGpaService,
  buildHbuJwGpaView,
  calculateHbuJwGpa,
  renderHbuJwGpaHtml,
  renderHbuJwGpaImage,
} from '../../../src/plugins/hbu-jw/gpa.js';
import {
  HbuJwLoginError
} from '../../../src/plugins/hbu-jw/jw-client.js';
import { HbuJwStore } from '../../../src/plugins/hbu-jw/store.js';
import type {
  DatabaseLike
} from '../../../src/plugins/hbu-jw/types.js';
import { cookieJar, createDatabase, createPuppeteerHarness, extractAtIds, identity, renderMessageContent, scoreRow } from './fixtures.js';

describe('hbu-jw GPA calculation', () => {
  it('calculates required-course GPA and excludes configured non-GPA courses', () => {
    const result = calculateHbuJwGpa([
      scoreRow({ id: { courseNumber: '2023D00003' }, courseName: '程序设计', credit: '3', gradePointScore: 4.5 }),
      scoreRow({ id: { courseNumber: '2023D00104' }, courseName: '算法设计与分析', credit: '3', gradePointScore: 4.8, academicYearCode: '2024-2025', termName: '秋' }),
      scoreRow({ id: { courseNumber: '2023S01002' }, courseName: '操作系统课程设计', credit: '1', gradePointScore: 4.2, academicYearCode: '2025-2026', termName: '秋' }),
      scoreRow({ id: { courseNumber: '3123G0006A' }, courseName: '形势与政策1', credit: '0.25', gradePointScore: 4.0 }),
      scoreRow({ id: { courseNumber: '6423G00002' }, courseName: '创业基础', credit: '2', gradePointScore: 4.1 }),
      scoreRow({ id: { courseNumber: '3723G00003' }, courseName: '大学生心理健康教育', credit: '1', gradePointScore: 4.3 }),
      scoreRow({ id: { courseNumber: '0823GRY017' }, courseName: '燕赵非遗鉴赏与体验', credit: '1', gradePointScore: 4.1 }),
      scoreRow({ id: { courseNumber: '0823GRY019' }, courseName: '坤舆艺术名家讲堂系列', credit: '1', gradePointScore: 4.6 }),
      scoreRow({ id: { courseNumber: 'TWX23G0008' }, courseName: '大学生心理健康', courseAttributeCode: '003', courseAttributeName: '任选' }),
      scoreRow({ id: { courseNumber: '2023D09999' }, courseName: '待录入绩点课程', credit: '2', gradePointScore: null }),
    ]);

    expect(result.gpa).toBeCloseTo((3 * 4.5 + 3 * 4.8 + 1 * 4.2) / 7, 8);
    expect(result.gpaRounded).toBe('4.59');
    expect(result.includedCourseCount).toBe(3);
    expect(result.includedCredits).toBe(7);
    expect(result.excludedNonRequiredCount).toBe(1);
    expect(result.excludedFixedCourses.map((row) => row.courseName)).toEqual(['形势与政策1', '创业基础', '大学生心理健康教育']);
    expect(result.excludedArtCourses.map((row) => row.courseName)).toEqual(['燕赵非遗鉴赏与体验', '坤舆艺术名家讲堂系列']);
    expect(result.skippedNoGradePointCourses.map((row) => row.courseName)).toEqual(['待录入绩点课程']);
    expect(result.coveredTerms).toEqual(['2023-2024 秋', '2024-2025 秋', '2025-2026 秋']);
    expect(result.professional.gpaRounded).toBe('4.59');
    expect(result.professional.includedCredits).toBe(7);
    expect(result.general.gpaRounded).toBeNull();
    expect(result.termTrend.map((point) => point.cumulativeGpaRounded)).toEqual(['4.50', '4.65', '4.59']);
  });

  it('partitions included courses into professional and general masks', () => {
    const result = calculateHbuJwGpa([
      scoreRow({ id: { courseNumber: 'MAJOR02' }, courseName: '程序设计', credit: 3, gradePointScore: 4.8, academicYearCode: '2024-2025', termName: '春' }),
      scoreRow({ id: { courseNumber: 'MAJOR01' }, courseName: '高等数学', credit: 4, gradePointScore: 4.5, academicYearCode: '2023-2024', termName: '秋' }),
      scoreRow({ id: { courseNumber: 'GENERAL01' }, courseName: '大学英语1', credit: 2, gradePointScore: 4, academicYearCode: '2023-2024', termName: '春' }),
      scoreRow({ id: { courseNumber: 'GENERAL02' }, courseName: '大学体育2', credit: 1, gradePointScore: 3.5, academicYearCode: '2024-2025', termName: '秋' }),
      scoreRow({ id: { courseNumber: 'OTHER01' }, courseName: '法学概论', credit: 2, gradePointScore: 4.2, academicYearCode: '2025-2026', termName: '秋' }),
    ]);

    expect(result.professional).toMatchObject({
      gpaRounded: '4.63',
      includedCredits: 7,
      includedCourseCount: 2,
    });
    expect(result.general).toMatchObject({
      gpaRounded: '3.98',
      includedCredits: 5,
      includedCourseCount: 3,
    });
    expect(result.professional.includedCredits + result.general.includedCredits).toBe(result.includedCredits);
    expect(result.termTrend.map((point) => point.label)).toEqual([
      '2023-2024 秋',
      '2023-2024 春',
      '2024-2025 秋',
      '2024-2025 春',
      '2025-2026 秋',
    ]);
    expect(result.termTrend.at(-1)?.cumulativeGpa).toBeCloseTo(result.gpa, 8);
  });

  it('renders the GPA view as a PNG card with category summaries and a trend chart', async () => {
    const result = calculateHbuJwGpa([
      scoreRow({ id: { courseNumber: 'MAJOR01' }, courseName: '高等数学', credit: 4, gradePointScore: 4.5, academicYearCode: '2023-2024', termName: '秋' }),
      scoreRow({ id: { courseNumber: 'GENERAL01' }, courseName: '大学英语1', credit: 2, gradePointScore: 4, academicYearCode: '2023-2024', termName: '春' }),
    ]);
    const view = buildHbuJwGpaView(result);
    const html = renderHbuJwGpaHtml(view);
    const { page, puppeteer, getNavigatedHtml } = createPuppeteerHarness();
    const image = await renderHbuJwGpaImage(puppeteer, view);

    expect(String(image)).toContain('image/png');
    expect(html).toContain('累计加权 GPA');
    expect(html).toContain('专业课 GPA');
    expect(html).toContain('公共基础 GPA');
    expect(html).toContain('其他计入必修课程');
    expect(html).toContain('累计 GPA 走势');
    expect(html).toContain('class="chart-grid" x1="68"');
    expect(html).toContain('class="chart-value-label" x="94"');
    expect(html).toContain('class="chart-term-label" x="94"');
    expect(html).not.toContain('当前所有已返回成绩');
    expect(html).not.toContain('必修课口径');
    expect(html).not.toContain('结果仅供参考');
    expect(getNavigatedHtml()).toBe(html);
    expect(page.screenshot).toHaveBeenCalledWith(expect.objectContaining({ type: 'png' }));
  });

  it('uses the authenticated session to query and render a GPA image', async () => {
    const ensureAuthenticated = vi.fn(async () => ({
      kind: 'authenticated' as const,
      cookieJar: cookieJar(),
    }));
    const getAllPassingScores = vi.fn(async () => [
      scoreRow({ id: { courseNumber: '2023D00003' }, courseName: '程序设计', credit: '3', gradePointScore: 4.5 }),
    ]);
    const { puppeteer } = createPuppeteerHarness();
    const service = new HbuJwGpaService({ ensureAuthenticated }, { getAllPassingScores }, puppeteer);

    const { reply } = await service.queryGpa(identity());

    expect(reply).toContainEqual(expect.objectContaining({
      type: 'img', attrs: expect.objectContaining({ src: expect.stringMatching(/^data:image\/png;base64,/) }),
    }));
    expect(extractAtIds(reply)).toEqual(['1405359129']);
    expect(ensureAuthenticated).toHaveBeenCalledWith(identity());
    expect(getAllPassingScores).toHaveBeenCalledWith(cookieJar());
  });

  it('writes remote GPA source rows into the academic cache', async () => {
    const database = createDatabase();
    const store = new HbuJwStore(database as unknown as DatabaseLike);
    const ensureAuthenticated = vi.fn(async () => ({
      kind: 'authenticated' as const,
      cookieJar: cookieJar(),
      credentialVersion: 1,
    }));
    const getAllPassingScores = vi.fn(async () => [
      scoreRow({ id: { courseNumber: '2023D00003' }, courseName: '程序设计', credit: '3', gradePointScore: 4.5 }),
    ]);
    const cache = new HbuJwAcademicCache(store, { getAllPassingScores } as never, () => Date.UTC(2026, 6, 1));
    const service = new HbuJwGpaService(
      { ensureAuthenticated },
      { getAllPassingScores },
      createPuppeteerHarness().puppeteer,
      cache,
    );

    await service.queryGpa(identity());

    expect(database.tables.get('hbu_jw_academic_item')).toMatchObject([
      {
        ownerKey: identity().ownerKey,
        credentialVersion: 1,
        dataKind: 'passing_score',
        scopeKey: 'all',
      },
    ]);
    expect(database.tables.get('hbu_jw_academic_item')?.[0]?.rawJson).toContain('程序设计');
  });

  it('falls back to cached GPA source rows with an explicit database marker', async () => {
    const database = createDatabase();
    const store = new HbuJwStore(database as unknown as DatabaseLike);
    const auth = {
      kind: 'authenticated' as const,
      cookieJar: cookieJar(),
      credentialVersion: 1,
    };
    const seedGetAllPassingScores = vi.fn(async () => [
      scoreRow({ id: { courseNumber: '2023D00003' }, courseName: '程序设计', credit: '3', gradePointScore: 4.5 }),
    ]);
    const seedCache = new HbuJwAcademicCache(store, { getAllPassingScores: seedGetAllPassingScores } as never, () => Date.UTC(2026, 6, 1));
    await new HbuJwGpaService(
      { ensureAuthenticated: vi.fn(async () => auth) },
      { getAllPassingScores: seedGetAllPassingScores },
      createPuppeteerHarness().puppeteer,
      seedCache,
    ).queryGpa(identity());

    const failingGetAllPassingScores = vi.fn(async () => {
      throw new HbuJwLoginError('学校 WebVPN 访问教务身份页失败（HTTP 502），请稍后重试', {
        code: 'academic_upstream_unavailable',
        diagnostic: 'broker status=503 code=academic_upstream_unavailable stage=academic_identity upstream_status=502',
        category: 'upstream',
        retryable: true,
      });
    });
    const failingCache = new HbuJwAcademicCache(store, { getAllPassingScores: failingGetAllPassingScores } as never, () => Date.UTC(2026, 6, 2));
    const service = new HbuJwGpaService(
      { ensureAuthenticated: vi.fn(async () => auth) },
      { getAllPassingScores: failingGetAllPassingScores },
      createPuppeteerHarness().puppeteer,
      failingCache,
    );

    const { reply } = await service.queryGpa(identity());

    expect(renderMessageContent(reply)).toContain('实时查询失败，以下为数据库记录');
    expect(renderMessageContent(reply)).toContain('失败原因：学校 WebVPN 访问教务身份页失败（HTTP 502），请稍后重试。');
    expect(reply).toContainEqual(expect.objectContaining({
      type: 'img', attrs: expect.objectContaining({ src: expect.stringMatching(/^data:image\/png;base64,/) }),
    }));
    expect(failingGetAllPassingScores).toHaveBeenCalledWith(cookieJar());
  });

  it('surfaces binding requirements before querying scores', async () => {
    const ensureAuthenticated = vi.fn(async () => ({
      kind: 'needs_binding' as const,
      reason: '请先发送“教务绑定”。',
    }));
    const getAllPassingScores = vi.fn();
    const { puppeteer } = createPuppeteerHarness();
    const service = new HbuJwGpaService({ ensureAuthenticated }, { getAllPassingScores }, puppeteer);

    await expect(service.queryGpa(identity())).rejects.toThrow('请先发送“教务绑定”。');
    expect(getAllPassingScores).not.toHaveBeenCalled();
    expect(puppeteer.page).not.toHaveBeenCalled();
  });
});
