import './hbu-jw-fixture.js';
import { describe, expect, it, vi } from 'vitest';
import {
  HbuJwCourseQueryService,
  buildHbuJwCourseQueryResultViews,
  matchCourseCandidates,
  renderHbuJwCourseQueryHelpImage,
  renderHbuJwCourseQueryResultHtml,
  resolveCourseQuerySequenceNumber,
} from '../src/plugins/hbu-jw/course-query.js';
import { cookieJar, createPuppeteerHarness, extractAtIds, identity, scoreRow, thisTermScoreRow } from './hbu-jw-fixture.js';

describe('hbu-jw course query module', () => {
  const terms = [
    { code: '2026-2027-1-2', label: '2026-2027学年秋(三学期)', selected: false },
    { code: '2025-2026-2-2', label: '2025-2026学年春(三学期)', selected: true },
    { code: '2025-2026-1-2', label: '2025-2026学年秋(三学期)', selected: false },
  ];

  it('renders a concise help image for the bare command', async () => {
    const { puppeteer, getNavigatedHtml } = createPuppeteerHarness();

    const image = await renderHbuJwCourseQueryHelpImage(puppeteer);

    expect(String(image)).toContain('image/png');
    expect(getNavigatedHtml()).toContain('课程查询');
    expect(getNavigatedHtml()).toContain('课程查询 &lt;课程&gt; [课序偏移]');
    expect(getNavigatedHtml()).toContain('课程查询 软件工程 1');
    expect(getNavigatedHtml()).toContain('0 查询课序 01');
    expect(getNavigatedHtml()).toContain('1 查询课序 02');
  });

  it('maps nonnegative sequence offsets to two-digit course sequence numbers', () => {
    expect(resolveCourseQuerySequenceNumber('0')).toBe('01');
    expect(resolveCourseQuerySequenceNumber('1')).toBe('02');
    expect(resolveCourseQuerySequenceNumber('9')).toBe('10');
    expect(() => resolveCourseQuerySequenceNumber('-1')).toThrow('必须是非负整数');
    expect(() => resolveCourseQuerySequenceNumber('2025-2026-2-2')).toThrow('必须是非负整数');
    expect(() => resolveCourseQuerySequenceNumber('99')).toThrow('0 到 98');
  });

  it('matches course numbers exactly before course name fuzzy matches', () => {
    const candidates = [
      {
        courseName: '模式识别与机器学习',
        courseNumber: '2023S01105',
        sequenceNumber: '02',
        propertyName: '任选',
        termCode: '2025-2026-2-2',
        termLabel: '2025-2026学年春(三学期)',
        params: { zxjxjhh: '2025-2026-2-2', kch: '2023S01105', kxh: '02', kssj: '20260620', kcsxdm: '003' },
      },
      {
        courseName: '模式识别与机器学习实验',
        courseNumber: '2023S01106',
        sequenceNumber: '02',
        propertyName: '任选',
        termCode: '2025-2026-2-2',
        termLabel: '2025-2026学年春(三学期)',
        params: { zxjxjhh: '2025-2026-2-2', kch: '2023S01106', kxh: '02', kssj: '20260620', kcsxdm: '003' },
      },
    ];
    const prefixCandidates = [
      {
        courseName: 'AB',
        courseNumber: 'A001',
        sequenceNumber: '01',
        propertyName: '必修',
        termCode: '2025-2026-2-2',
        termLabel: '2025-2026学年春(三学期)',
        params: { zxjxjhh: '2025-2026-2-2', kch: 'A001', kxh: '01', kssj: '20260620', kcsxdm: '001' },
      },
      {
        courseName: 'ABC',
        courseNumber: 'A002',
        sequenceNumber: '01',
        propertyName: '必修',
        termCode: '2025-2026-2-2',
        termLabel: '2025-2026学年春(三学期)',
        params: { zxjxjhh: '2025-2026-2-2', kch: 'A002', kxh: '01', kssj: '20260620', kcsxdm: '001' },
      },
    ];

    expect(matchCourseCandidates(candidates, '2023S01105').map((course) => course.courseName)).toEqual(['模式识别与机器学习']);
    expect(matchCourseCandidates(candidates, '模式识别').map((course) => course.courseName)).toEqual(['模式识别与机器学习']);
    expect(matchCourseCandidates(prefixCandidates, 'A').map((course) => course.courseName)).toEqual(['AB']);
    expect(matchCourseCandidates(prefixCandidates, 'AB').map((course) => course.courseName)).toEqual(['AB']);
  });

  it('uses the authenticated session to query and render one course detail list', async () => {
    const ensureAuthenticated = vi.fn(async () => ({
      kind: 'authenticated' as const,
      cookieJar: cookieJar(),
    }));
    const getSubitemScoreTerms = vi.fn(async () => terms);
    const getThisTermScores = vi.fn(async () => [
      thisTermScoreRow({
        id: {
          courseNumber: '2023S01105',
          executiveEducationPlanNumber: '2025-2026-2-2',
          examtime: '20260620',
          studentNumber: '20231202051',
        },
        coureSequenceNumber: '02',
        courseName: '模式识别与机器学习',
        coursePropertyCode: '003',
        coursePropertyName: '任选',
      }),
    ]);
    const getSubitemScoreDetails = vi.fn(async () => ({
      params: { zxjxjhh: '2025-2026-2-2', kch: '2023S01105', kxh: '02', kssj: '20260620', kcsxdm: '003' },
      message: '',
      rows: [
        { id: { studentNumber: '20221202009', scoreTypeCode: '001' }, pscj: 68, qzcj: null, qmcj: 0, zcj: 27.2, remark: '2026-04-28' },
        { id: { studentNumber: '20221202010', scoreTypeCode: '002' }, pscj: null, qzcj: null, qmcj: null, zcj: null, remark: '2026-04-28' },
        { id: { studentNumber: '20221202011', scoreTypeCode: '003' }, pscj: null, qzcj: null, qmcj: null, zcj: null, remark: '2026-04-28' },
      ],
    }));
    const { puppeteer, getNavigatedHtml } = createPuppeteerHarness();
    const service = new HbuJwCourseQueryService(
      { ensureAuthenticated },
      { getAllPassingScores: vi.fn(), getSubitemScoreTerms, getThisTermScores, getSubitemScoreDetails },
      puppeteer,
    );

    const { reply } = await service.queryCourse(identity(), { courseQuery: '模式识别' });

    expect(extractAtIds(reply)).toEqual(['1405359129']);
    expect(reply).toContainEqual(expect.objectContaining({
      type: 'img', attrs: expect.objectContaining({ src: expect.stringMatching(/^data:image\/png;base64,/) }),
    }));
    expect(getThisTermScores).toHaveBeenCalledWith(cookieJar());
    expect(getSubitemScoreDetails).toHaveBeenCalledWith(
      cookieJar(),
      { zxjxjhh: '2025-2026-2-2', kch: '2023S01105', kxh: '02', kssj: '20260620', kcsxdm: '003' },
    );
    expect(getNavigatedHtml()).toContain('模式识别与机器学习');
    expect(getNavigatedHtml()).toContain('20221202009');
    expect(getNavigatedHtml()).toContain('27.2');
    expect(getNavigatedHtml()).toContain('<th class="type-col">类型</th>');
    expect(getNavigatedHtml()).toContain('001');
    expect(getNavigatedHtml()).not.toContain('20221202010');
    expect(getNavigatedHtml()).not.toContain('20221202011');
  });

  it('queries the authenticated student all-passing scores for a historical course detail', async () => {
    const ensureAuthenticated = vi.fn(async () => ({
      kind: 'authenticated' as const,
      cookieJar: cookieJar(),
    }));
    const getAllPassingScores = vi.fn(async () => [
      scoreRow({
        id: {
          courseNumber: '2023S01003',
          coureSequenceNumber: '01',
          executiveEducationPlanNumber: '2023-2024-1-1',
          startTime: '20240118',
        },
        courseName: '软件工程',
        courseScore: '97',
        gradePointScore: 4.5,
        rank: '3/78',
        avgcj: '88.2',
        academicYearCode: '2023-2024',
        termName: '秋',
        operatingTime: '2024-01-20 10:30',
      }),
    ]);
    const getThisTermScores = vi.fn();
    const getSubitemScoreTerms = vi.fn();
    const getSubitemScoreDetails = vi.fn();
    const { puppeteer, getNavigatedHtml } = createPuppeteerHarness();
    const service = new HbuJwCourseQueryService(
      { ensureAuthenticated },
      { getAllPassingScores, getSubitemScoreTerms, getThisTermScores, getSubitemScoreDetails },
      puppeteer,
    );

    const { reply } = await service.queryOwnCourseScore(identity(), '软件工程');
    const html = getNavigatedHtml();

    expect(extractAtIds(reply)).toEqual(['1405359129']);
    expect(reply).toContainEqual(expect.objectContaining({
      type: 'img', attrs: expect.objectContaining({ src: expect.stringMatching(/^data:image\/png;base64,/) }),
    }));
    expect(html).toContain('课程成绩详情');
    expect(html).toContain('软件工程');
    expect(html).toContain('总评成绩');
    expect(html).toContain('97');
    expect(html).toContain('4.5');
    expect(html).toContain('3/78');
    expect(html).toContain('88.2');
    expect(html).toContain('2023-2024');
    expect(html).toContain('2024-01-20');
    expect(getAllPassingScores).toHaveBeenCalledWith(cookieJar());
    expect(getThisTermScores).not.toHaveBeenCalled();
    expect(getSubitemScoreTerms).not.toHaveBeenCalled();
    expect(getSubitemScoreDetails).not.toHaveBeenCalled();
  });

  it('does not require a student number because all-passing scores are already account-scoped', async () => {
    const ensureAuthenticated = vi.fn(async () => ({
      kind: 'authenticated' as const,
      cookieJar: cookieJar(),
    }));
    const getAllPassingScores = vi.fn(async () => [
      scoreRow({
        id: { courseNumber: '2023S01003' },
        courseName: '软件工程',
        courseScore: '90',
      }),
    ]);
    const getSubitemScoreTerms = vi.fn();
    const getThisTermScores = vi.fn();
    const getSubitemScoreDetails = vi.fn();
    const { puppeteer, getNavigatedHtml } = createPuppeteerHarness();
    const service = new HbuJwCourseQueryService(
      { ensureAuthenticated },
      { getAllPassingScores, getSubitemScoreTerms, getThisTermScores, getSubitemScoreDetails },
      puppeteer,
    );

    await service.queryOwnCourseScore(identity(), '软件工程');

    expect(getNavigatedHtml()).toContain('90');
    expect(getSubitemScoreDetails).not.toHaveBeenCalled();
  });

  it('renders the score type that contains recorded score values', async () => {
    const ensureAuthenticated = vi.fn(async () => ({
      kind: 'authenticated' as const,
      cookieJar: cookieJar(),
    }));
    const getSubitemScoreTerms = vi.fn(async () => terms);
    const getThisTermScores = vi.fn(async () => [
      thisTermScoreRow({
        id: {
          courseNumber: '2023S01006',
          executiveEducationPlanNumber: '2025-2026-2-2',
          examtime: '20260620',
          studentNumber: '20231202051',
        },
        coureSequenceNumber: '01',
        courseName: '硬件系统开发实训',
        coursePropertyCode: '001',
        coursePropertyName: '必修',
      }),
    ]);
    const getSubitemScoreDetails = vi.fn(async () => ({
      params: { zxjxjhh: '2025-2026-2-2', kch: '2023S01006', kxh: '01', kssj: '20260620', kcsxdm: '001' },
      message: '',
      rows: [
        { id: { studentNumber: '20231202009', scoreTypeCode: '001' }, pscj: null, qzcj: null, qmcj: null, zcj: null, remark: '2026-04-28' },
        { id: { studentNumber: '20231202010', scoreTypeCode: '002' }, pscj: 94, qzcj: null, qmcj: null, zcj: 94, remark: '2026-04-28' },
        { id: { studentNumber: '20231202011', scoreTypeCode: '003' }, pscj: null, qzcj: null, qmcj: null, zcj: null, remark: '2026-04-28' },
      ],
    }));
    const { puppeteer, getNavigatedHtml } = createPuppeteerHarness();
    const service = new HbuJwCourseQueryService(
      { ensureAuthenticated },
      { getAllPassingScores: vi.fn(), getSubitemScoreTerms, getThisTermScores, getSubitemScoreDetails },
      puppeteer,
    );

    await service.queryCourse(identity(), { courseQuery: '硬件系统开发实训' });

    expect(getNavigatedHtml()).toContain('硬件系统开发实训');
    expect(getNavigatedHtml()).toContain('类型 002');
    expect(getNavigatedHtml()).toContain('20231202010');
    expect(getNavigatedHtml()).toContain('94');
    expect(getNavigatedHtml()).not.toContain('20231202009');
    expect(getNavigatedHtml()).not.toContain('20231202011');
  });

  it('uses sequence offset one to query course sequence 02', async () => {
    const ensureAuthenticated = vi.fn(async () => ({
      kind: 'authenticated' as const,
      cookieJar: cookieJar(),
    }));
    const getSubitemScoreTerms = vi.fn(async () => terms);
    const getThisTermScores = vi.fn(async () => [
      thisTermScoreRow({
        id: {
          courseNumber: '2023S01003',
          executiveEducationPlanNumber: '2025-2026-2-2',
          examtime: '20260620',
          studentNumber: '20231202051',
        },
        coureSequenceNumber: '01',
        courseName: '软件工程',
        coursePropertyCode: '001',
        coursePropertyName: '必修',
      }),
    ]);
    const getSubitemScoreDetails = vi.fn(async () => ({
      params: { zxjxjhh: '2025-2026-2-2', kch: '2023S01003', kxh: '02', kssj: '20260620', kcsxdm: '001' },
      message: '',
      rows: [
        { id: { studentNumber: '20231202002', scoreTypeCode: '001' }, pscj: 96, qzcj: null, qmcj: 90, zcj: 93, remark: '2026-04-28' },
      ],
    }));
    const { puppeteer, getNavigatedHtml } = createPuppeteerHarness();
    const service = new HbuJwCourseQueryService(
      { ensureAuthenticated },
      { getAllPassingScores: vi.fn(), getSubitemScoreTerms, getThisTermScores, getSubitemScoreDetails },
      puppeteer,
    );

    await service.queryCourse(identity(), { courseQuery: '软件工程', sequenceOffsetInput: '1' });

    expect(getSubitemScoreDetails).toHaveBeenCalledWith(
      cookieJar(),
      { zxjxjhh: '2025-2026-2-2', kch: '2023S01003', kxh: '02', kssj: '20260620', kcsxdm: '001' },
    );
    expect(getNavigatedHtml()).toContain('软件工程');
    expect(getNavigatedHtml()).toContain('课序 02');
    expect(getNavigatedHtml()).toContain('20231202002');
  });

  it('rejects removed term syntax as an invalid sequence offset', async () => {
    const ensureAuthenticated = vi.fn(async () => ({
      kind: 'authenticated' as const,
      cookieJar: cookieJar(),
    }));
    const getSubitemScoreTerms = vi.fn(async () => terms);
    const getThisTermScores = vi.fn(async () => [
      thisTermScoreRow({
        id: {
          courseNumber: '2023S01003',
          executiveEducationPlanNumber: '2025-2026-2-2',
          examtime: '20260620',
          studentNumber: '20231202051',
        },
        coureSequenceNumber: '01',
        courseName: '软件工程',
        coursePropertyCode: '001',
        coursePropertyName: '必修',
      }),
    ]);
    const getSubitemScoreDetails = vi.fn();
    const { puppeteer } = createPuppeteerHarness();
    const service = new HbuJwCourseQueryService(
      { ensureAuthenticated },
      { getAllPassingScores: vi.fn(), getSubitemScoreTerms, getThisTermScores, getSubitemScoreDetails },
      puppeteer,
    );

    await expect(service.queryCourse(identity(), { courseQuery: '软件工程', sequenceOffsetInput: '-1' }))
      .rejects.toThrow('课序偏移必须是非负整数');
    expect(getSubitemScoreDetails).not.toHaveBeenCalled();
  });

  it('renders a clear empty-score message when detail rows have no score values', () => {
    const pages = buildHbuJwCourseQueryResultViews({
      courseName: '硬件系统开发实训',
      courseNumber: '2023S01006',
      sequenceNumber: '01',
      propertyName: '必修',
      termCode: '2025-2026-2-2',
      termLabel: '2025-2026学年春(三学期)',
      params: { zxjxjhh: '2025-2026-2-2', kch: '2023S01006', kxh: '01', kssj: '20260620', kcsxdm: '001' },
    }, [
      { id: { studentNumber: '20231202009', scoreTypeCode: '001' }, pscj: null, qzcj: null, qmcj: null, zcj: null },
      { id: { studentNumber: '20231202010', scoreTypeCode: '002' }, pscj: null, qzcj: null, qmcj: null, zcj: null },
    ]);

    expect(renderHbuJwCourseQueryResultHtml(pages[0]!)).toContain('接口返回 2 条记录，但成绩字段为空');
  });

  it('sorts course query detail rows by student number before rendering', () => {
    const pages = buildHbuJwCourseQueryResultViews({
      courseName: '硬件系统开发实训',
      courseNumber: '2023S01006',
      sequenceNumber: '01',
      propertyName: '必修',
      termCode: '2025-2026-2-2',
      termLabel: '2025-2026学年春(三学期)',
      params: { zxjxjhh: '2025-2026-2-2', kch: '2023S01006', kxh: '01', kssj: '20260620', kcsxdm: '001' },
    }, [
      { id: { studentNumber: '20231202012', scoreTypeCode: '002' }, pscj: 93, qzcj: null, qmcj: null, zcj: 93 },
      { id: { studentNumber: '20231202010', scoreTypeCode: '002' }, pscj: 94, qzcj: null, qmcj: null, zcj: 94 },
      { id: { studentNumber: '', scoreTypeCode: '002' }, pscj: 91, qzcj: null, qmcj: null, zcj: 91 },
      { id: { studentNumber: '20231202011', scoreTypeCode: '002' }, pscj: 92, qzcj: null, qmcj: null, zcj: 92 },
    ]);

    expect(pages[0]?.rows.map((row) => row.studentNumber)).toEqual([
      '20231202010',
      '20231202011',
      '20231202012',
      '—',
    ]);
  });

  it('renders course query result pages with at most one hundred rows each', () => {
    const rows = Array.from({ length: 101 }, (_, index) => ({
      id: { studentNumber: `20231202${String(index).padStart(3, '0')}`, scoreTypeCode: '001' },
      pscj: 80,
      qzcj: null,
      qmcj: 70,
      zcj: 74,
      remark: '2026-04-28',
    }));
    const pages = buildHbuJwCourseQueryResultViews({
      courseName: '模式识别与机器学习',
      courseNumber: '2023S01105',
      sequenceNumber: '02',
      propertyName: '任选',
      termCode: '2025-2026-2-2',
      termLabel: '2025-2026学年春(三学期)',
      params: { zxjxjhh: '2025-2026-2-2', kch: '2023S01105', kxh: '02', kssj: '20260620', kcsxdm: '003' },
    }, rows);

    expect(pages).toHaveLength(2);
    expect(pages[0]?.rows).toHaveLength(100);
    expect(pages[1]?.rows).toHaveLength(1);
    expect(renderHbuJwCourseQueryResultHtml(pages[1]!)).toContain('2/2');
  });
});
