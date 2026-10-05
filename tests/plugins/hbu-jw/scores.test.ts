import './fixtures.js';
import { describe, expect, it, vi } from 'vitest';
import {
  HbuJwAcademicCache
} from '../../../src/plugins/hbu-jw/academic-cache.js';
import { HbuJwStore } from '../../../src/plugins/hbu-jw/store.js';
import {
  HbuJwTermScoresService,
  buildHbuJwHistoricalTermScoresView,
  buildHbuJwTermScoresView,
  groupHbuJwPassingScoresByTerm,
  renderHbuJwTermScoresImage,
} from '../../../src/plugins/hbu-jw/term-scores.js';
import type {
  DatabaseLike
} from '../../../src/plugins/hbu-jw/types.js';
import { cookieJar, createDatabase, createPuppeteerHarness, extractAtIds, identity, renderMessageContent, scoreRow, thisTermScoreRow } from './fixtures.js';

describe('hbu-jw term scores module', () => {
  it('groups historical scores chronologically and calculates GPA deltas from prior terms only', () => {
    const allPassingRows = [
      scoreRow({
        id: { courseNumber: 'BASE001' },
        courseName: '首学期基础课',
        courseScore: 90,
        credit: 3,
        gradePointScore: 4,
        academicYearCode: '2023-2024',
        termName: '秋',
      }),
      scoreRow({
        id: { courseNumber: 'TARGET_HIGH', coureSequenceNumber: '01' },
        courseName: '先录入高绩点',
        courseScore: 100,
        credit: 3,
        gradePointScore: 5,
        academicYearCode: '2023-2024',
        termName: '春',
        avgcj: 86.2,
        rank: '1/80',
        operatingTime: '20240701080000',
      }),
      scoreRow({
        id: { courseNumber: 'TARGET_LOW', coureSequenceNumber: '02' },
        courseName: '后录入低绩点',
        courseScore: 70,
        credit: 3,
        gradePointScore: 2,
        academicYearCode: '2023-2024',
        termName: '春',
        operatingTime: '20240701110000',
      }),
      scoreRow({
        id: { courseNumber: 'FUTURE001' },
        courseName: '后续学期课程',
        courseScore: 60,
        credit: 3,
        gradePointScore: 1,
        academicYearCode: '2024-2025',
        termName: '秋',
      }),
    ];

    const terms = groupHbuJwPassingScoresByTerm(allPassingRows);
    const firstTermView = buildHbuJwHistoricalTermScoresView(terms[0]!, allPassingRows, 0);
    const selected = terms[1]!;
    const view = buildHbuJwHistoricalTermScoresView(selected, allPassingRows, 1);

    expect(terms.map(({ term }) => term.label)).toEqual([
      '2023-2024 秋',
      '2023-2024 春',
      '2024-2025 秋',
    ]);
    expect(firstTermView.rows[0]?.gpaDeltaText).toBe('+4.000');
    expect(view.title).toBe('河北大学第 2 学期成绩');
    expect(view.subtitle).toBe('2023-2024 春 · 2 门课程 · 6 学分');
    expect(view.rows.map((row) => [
      row.courseName,
      row.scoreText,
      row.gradePointText,
      row.averageText,
      row.rankText,
      row.gpaDeltaText,
    ])).toEqual([
      ['先录入高绩点', '100', '5', '86.2', '1/80', '+0.500'],
      ['后录入低绩点', '70', '2', '—', '—', '-0.833'],
    ]);
  });

  it('builds a concise term score table view with status counts', () => {
    const confirmedRow = thisTermScoreRow();
    const recordedRow = thisTermScoreRow({
      id: { courseNumber: '2023S01004', executiveEducationPlanNumber: '2025-2026-2-2' },
      courseName: '编译原理',
      credit: 3,
      courseScore: '84',
      gradePoint: 4.2,
      inputStatusCode: '04',
      inputStatusExplain: '暂存',
    });
    const pendingRow = thisTermScoreRow({
      id: { courseNumber: '2023S01005', executiveEducationPlanNumber: '2025-2026-2-2' },
      courseName: '网络安全基础实验',
      credit: 1,
      courseScore: '',
      gradePoint: 4.8,
      inputStatusCode: '01',
      inputStatusExplain: '尚未录入',
    });
    const view = buildHbuJwTermScoresView({
      mode: 'full',
      rows: [confirmedRow, recordedRow, pendingRow],
      allPassingRows: [
        scoreRow({
          id: { courseNumber: '2023S01003' },
          courseName: '软件工程',
          credit: 3,
          gradePointScore: 4.5,
        }),
      ],
      statusOverrides: new Map([[recordedRow, { kind: 'recorded', recordedCount: 2 }]]),
    });

    expect(view.subtitle).toBe('2025-2026 春 · 3 门课程 · 7 学分');
    expect(view.confirmedCount).toBe(1);
    expect(view.recordedCount).toBe(1);
    expect(view.pendingCount).toBe(1);
    expect(view.rows.map((row) => [row.courseName, row.statusText, row.timeText, row.scoreText, row.gradePointText, row.gpaDeltaText])).toEqual([
      ['软件工程', '确定', '—', '97', '4.5', '+4.500'],
      ['编译原理', '已录入2', '—', '84', '—', '待确定'],
      ['网络安全基础实验', '尚未录入', '—', '—', '—', '—'],
    ]);
  });

  it('builds anonymous term score rows without exposing sensitive score fields', () => {
    const confirmedRow = thisTermScoreRow({
      avgcj: '88.2',
      rank: '3/78',
    });
    const recordedRow = thisTermScoreRow({
      id: { courseNumber: '2023S01004', executiveEducationPlanNumber: '2025-2026-2-2' },
      courseName: '暂存课程',
      courseScore: '84',
      gradePoint: 4.2,
      inputStatusCode: '04',
      inputStatusExplain: '暂存',
      avgcj: '82.5',
      rank: '10/78',
    });
    const pendingRow = thisTermScoreRow({
      id: { courseNumber: '2023S01005', executiveEducationPlanNumber: '2025-2026-2-2' },
      courseName: '未录入课程',
      courseScore: '',
      gradePoint: '',
      inputStatusCode: '01',
      inputStatusExplain: '尚未录入',
      avgcj: '',
      rank: '',
    });
    const view = buildHbuJwTermScoresView({
      mode: 'anonymous',
      rows: [confirmedRow, recordedRow, pendingRow],
      statusOverrides: new Map([[recordedRow, { kind: 'recorded', recordedCount: 12 }]]),
    });

    expect(view.rows.map((row) => [
      row.courseName,
      row.statusText,
      row.scoreText,
      row.gradePointText,
      row.averageText,
      row.rankText,
      row.gpaDeltaText,
      row.gpaDeltaKind,
    ])).toEqual([
      ['软件工程', '确定', '*', '*', '88.2', '*', '*', 'anonymous'],
      ['暂存课程', '已录入12', '*', '*', '—', '*', '*', 'anonymous'],
      ['未录入课程', '尚未录入', '*', '*', '—', '*', '*', 'anonymous'],
    ]);
  });

  it('sorts term scores by status and time while calculating cumulative GPA deltas', () => {
    const recordedRow = thisTermScoreRow({
      id: { courseNumber: 'TEMP001', executiveEducationPlanNumber: '2025-2026-2-2' },
      courseName: '暂存课程',
      courseScore: '91',
      gradePoint: 4.7,
      inputStatusCode: '04',
      inputStatusExplain: '暂存',
      operatetime: '20260701090000',
    });
    const view = buildHbuJwTermScoresView({
      mode: 'full',
      rows: [
        recordedRow,
        thisTermScoreRow({
          id: { courseNumber: 'CURR_LOW', executiveEducationPlanNumber: '2025-2026-2-2' },
          courseName: '后确定低绩点',
          credit: 3,
          gradePoint: 2,
          courseScore: '70',
          operatetime: '20260701110000',
        }),
        thisTermScoreRow({
          id: { courseNumber: 'PENDING001', executiveEducationPlanNumber: '2025-2026-2-2' },
          courseName: '未录入课程',
          courseScore: '',
          gradePoint: '',
          inputStatusCode: '01',
          inputStatusExplain: '尚未录入',
          operatetime: '20260630120000',
        }),
        thisTermScoreRow({
          id: { courseNumber: 'ELECTIVE001', executiveEducationPlanNumber: '2025-2026-2-2' },
          courseName: '选修课程',
          credit: 2,
          gradePoint: 4.9,
          courseScore: '99',
          coursePropertyCode: '003',
          coursePropertyName: '任选',
          operatetime: '20260701103000',
        }),
        thisTermScoreRow({
          id: { courseNumber: 'CURR_HIGH', executiveEducationPlanNumber: '2025-2026-2-2' },
          courseName: '先确定高绩点',
          credit: 3,
          gradePoint: 5,
          courseScore: '99',
          operatetime: '20260701080000',
        }),
      ],
      allPassingRows: [
        scoreRow({ id: { courseNumber: 'BASE001' }, courseName: '历史课程', credit: 3, gradePointScore: 4 }),
        scoreRow({ id: { courseNumber: 'CURR_HIGH' }, courseName: '先确定高绩点', credit: 3, gradePointScore: 5 }),
        scoreRow({ id: { courseNumber: 'CURR_LOW' }, courseName: '后确定低绩点', credit: 3, gradePointScore: 2 }),
        scoreRow({
          id: { courseNumber: 'ELECTIVE001' },
          courseName: '选修课程',
          credit: 2,
          gradePointScore: 4.9,
          courseAttributeCode: '003',
          courseAttributeName: '任选',
        }),
      ],
      statusOverrides: new Map([[recordedRow, { kind: 'recorded', recordedCount: 3 }]]),
    });

    expect(view.rows.map((row) => row.courseName)).toEqual([
      '先确定高绩点',
      '选修课程',
      '后确定低绩点',
      '暂存课程',
      '未录入课程',
    ]);
    expect(view.rows.map((row) => [row.timeText, row.gpaDeltaText, row.gpaDeltaKind])).toEqual([
      ['07-01 08:00', '+0.500', 'positive'],
      ['07-01 10:30', '不计', 'not-counted'],
      ['07-01 11:00', '-0.833', 'negative'],
      ['07-01 09:00', '待确定', 'pending'],
      ['06-30 12:00', '—', 'missing'],
    ]);
  });

  it('renders the term score view as a PNG image with the core table in the HTML', async () => {
    const { page, puppeteer, getNavigatedHtml } = createPuppeteerHarness();
    const recordedRow = thisTermScoreRow({
      id: { courseNumber: '2023S01004', executiveEducationPlanNumber: '2025-2026-2-2' },
      courseName: '编译原理',
      courseScore: '84',
      inputStatusCode: '04',
      inputStatusExplain: '暂存',
    });
    const image = await renderHbuJwTermScoresImage(
      puppeteer,
      buildHbuJwTermScoresView({
        mode: 'full',
        rows: [thisTermScoreRow(), recordedRow],
        allPassingRows: [
          scoreRow({ id: { courseNumber: '2023S01003' }, courseName: '软件工程', credit: 3, gradePointScore: 4.5 }),
        ],
        statusOverrides: new Map([[recordedRow, { kind: 'recorded', recordedCount: 1 }]]),
      }),
    );

    expect(String(image)).toContain('image/png');
    expect(getNavigatedHtml()).toContain('河北大学本学期成绩');
    expect(getNavigatedHtml()).toContain('软件工程');
    expect(getNavigatedHtml()).toContain('编译原理');
    expect(getNavigatedHtml()).toContain('时间');
    expect(getNavigatedHtml()).toContain('GPA增量');
    expect(getNavigatedHtml()).toContain('已录入1');
    expect(getNavigatedHtml()).toContain('status-recorded');
    expect(getNavigatedHtml()).toContain('gpa-positive');
    expect(getNavigatedHtml()).toContain('gpa-pending');
    expect(getNavigatedHtml()).toContain('<table>');
    expect(page.screenshot).toHaveBeenCalledWith(expect.objectContaining({ type: 'png' }));
  });

  it('uses the authenticated session to query and render term scores', async () => {
    const ensureAuthenticated = vi.fn(async () => ({
      kind: 'authenticated' as const,
      cookieJar: cookieJar(),
    }));
    const getThisTermScores = vi.fn(async () => [thisTermScoreRow()]);
    const getAllPassingScores = vi.fn(async () => [
      scoreRow({ id: { courseNumber: '2023S01003' }, courseName: '软件工程', credit: 3, gradePointScore: 4.5 }),
    ]);
    const getSubitemScoreDetails = vi.fn();
    const { puppeteer } = createPuppeteerHarness();
    const service = new HbuJwTermScoresService(
      { ensureAuthenticated },
      { getThisTermScores, getAllPassingScores, getSubitemScoreDetails },
      puppeteer,
    );

    const { reply } = await service.queryTermScores(identity());

    expect(extractAtIds(reply)).toEqual(['1405359129']);
    expect(reply).toContainEqual(expect.objectContaining({
      type: 'img', attrs: expect.objectContaining({ src: expect.stringMatching(/^data:image\/png;base64,/) }),
    }));
    expect(ensureAuthenticated).toHaveBeenCalledWith(identity());
    expect(getThisTermScores).toHaveBeenCalledWith(cookieJar());
    expect(getAllPassingScores).toHaveBeenCalledWith(cookieJar());
    expect(getSubitemScoreDetails).not.toHaveBeenCalled();
  });

  it('queries historical scores remotely once and serves later requests from the database', async () => {
    const database = createDatabase();
    const store = new HbuJwStore(database as unknown as DatabaseLike);
    const auth = {
      kind: 'authenticated' as const,
      cookieJar: cookieJar(),
      credentialVersion: 1,
    };
    const ensureAuthenticated = vi.fn(async () => auth);
    const getAllPassingScores = vi.fn(async () => [
      scoreRow({
        id: { courseNumber: 'FIRST001', coureSequenceNumber: '01' },
        courseName: '入学首学期课程',
        courseScore: 95,
        academicYearCode: '2023-2024',
        termName: '秋',
      }),
    ]);
    const client = {
      getThisTermScores: vi.fn(),
      getAllPassingScores,
      getSubitemScoreDetails: vi.fn(),
    };
    const cache = new HbuJwAcademicCache(store, client as never, () => Date.UTC(2026, 6, 1));
    const { puppeteer, getNavigatedHtml } = createPuppeteerHarness();
    const service = new HbuJwTermScoresService({ ensureAuthenticated }, client, puppeteer, cache);

    const { reply: firstReply } = await service.queryTermScores(identity(), 'full', 0);
    const { reply: secondReply } = await service.queryTermScores(identity(), 'full', 0);

    expect(renderMessageContent(firstReply)).not.toContain('实时查询失败');
    expect(renderMessageContent(secondReply)).not.toContain('实时查询失败');
    expect(getNavigatedHtml()).toContain('河北大学第 1 学期成绩');
    expect(getNavigatedHtml()).toContain('入学首学期课程');
    expect(getAllPassingScores).toHaveBeenCalledTimes(1);
    expect(client.getThisTermScores).not.toHaveBeenCalled();
    expect(client.getSubitemScoreDetails).not.toHaveBeenCalled();
  });

  it('falls back to cached term score rows with an explicit database marker', async () => {
    const database = createDatabase();
    const store = new HbuJwStore(database as unknown as DatabaseLike);
    const auth = {
      kind: 'authenticated' as const,
      cookieJar: cookieJar(),
      credentialVersion: 1,
    };
    const ensureAuthenticated = vi.fn(async () => auth);
    const seedTermRows = [
      thisTermScoreRow({
        id: { courseNumber: 'CACHE001', executiveEducationPlanNumber: '2025-2026-2-2' },
        courseName: '缓存软件工程',
        credit: 3,
        gradePoint: 4.5,
      }),
    ];
    const seedPassingRows = [
      scoreRow({ id: { courseNumber: 'CACHE001' }, courseName: '缓存软件工程', credit: 3, gradePointScore: 4.5 }),
    ];
    const seedClient = {
      getThisTermScores: vi.fn(async () => seedTermRows),
      getAllPassingScores: vi.fn(async () => seedPassingRows),
      getSubitemScoreDetails: vi.fn(),
    };
    const seedCache = new HbuJwAcademicCache(store, seedClient as never, () => Date.UTC(2026, 6, 1));
    await new HbuJwTermScoresService(
      { ensureAuthenticated },
      seedClient,
      createPuppeteerHarness().puppeteer,
      seedCache,
    ).queryTermScores(identity());

    const failingClient = {
      getThisTermScores: vi.fn(async () => {
        throw new Error('jw term scores unavailable');
      }),
      getAllPassingScores: vi.fn(async () => {
        throw new Error('jw passing scores unavailable');
      }),
      getSubitemScoreDetails: vi.fn(),
    };
    const fallbackCache = new HbuJwAcademicCache(store, failingClient as never, () => Date.UTC(2026, 6, 2));
    const { puppeteer, getNavigatedHtml } = createPuppeteerHarness();
    const service = new HbuJwTermScoresService(
      { ensureAuthenticated },
      failingClient,
      puppeteer,
      fallbackCache,
    );

    const { reply } = await service.queryTermScores(identity());

    expect(renderMessageContent(reply)).toContain('实时查询失败，以下为数据库记录');
    expect(getNavigatedHtml()).toContain('缓存软件工程');
    expect(failingClient.getThisTermScores).toHaveBeenCalledWith(cookieJar());
    expect(failingClient.getAllPassingScores).toHaveBeenCalledWith(cookieJar());
  });

  it('does not use cached term score rows from another credential version', async () => {
    const database = createDatabase();
    const store = new HbuJwStore(database as unknown as DatabaseLike);
    const seedClient = {
      getThisTermScores: vi.fn(async () => [thisTermScoreRow({ courseName: '旧账号课程' })]),
      getAllPassingScores: vi.fn(async () => [scoreRow({ id: { courseNumber: '2023S01003' }, courseName: '旧账号课程', credit: 3, gradePointScore: 4.5 })]),
      getSubitemScoreDetails: vi.fn(),
    };
    const seedCache = new HbuJwAcademicCache(store, seedClient as never, () => Date.UTC(2026, 6, 1));
    await new HbuJwTermScoresService(
      {
        ensureAuthenticated: vi.fn(async () => ({
          kind: 'authenticated' as const,
          cookieJar: cookieJar(),
          credentialVersion: 1,
        })),
      },
      seedClient,
      createPuppeteerHarness().puppeteer,
      seedCache,
    ).queryTermScores(identity());

    const failingClient = {
      getThisTermScores: vi.fn(async () => {
        throw new Error('jw unavailable');
      }),
      getAllPassingScores: vi.fn(async () => {
        throw new Error('jw unavailable');
      }),
      getSubitemScoreDetails: vi.fn(),
    };
    const fallbackCache = new HbuJwAcademicCache(store, failingClient as never, () => Date.UTC(2026, 6, 2));
    const service = new HbuJwTermScoresService(
      {
        ensureAuthenticated: vi.fn(async () => ({
          kind: 'authenticated' as const,
          cookieJar: cookieJar(),
          credentialVersion: 2,
        })),
      },
      failingClient,
      createPuppeteerHarness().puppeteer,
      fallbackCache,
    );

    await expect(service.queryTermScores(identity())).rejects.toThrow('jw unavailable');
    expect(database.tables.get('hbu_jw_academic_item')?.some((row) => row.credentialVersion === 1)).toBe(true);
    expect(database.tables.get('hbu_jw_academic_item')?.some((row) => row.credentialVersion === 2)).toBe(false);
  });

  it('uses primary look result row counts for recorded term score status', async () => {
    const ensureAuthenticated = vi.fn(async () => ({
      kind: 'authenticated' as const,
      cookieJar: cookieJar(),
    }));
    const getThisTermScores = vi.fn(async () => [
      thisTermScoreRow({
        id: {
          courseNumber: '2023S01004',
          executiveEducationPlanNumber: '2025-2026-2-2',
          examtime: '20260620',
          studentNumber: '20231202051',
        },
        courseName: '编译原理',
        courseScore: '84',
        inputStatusCode: '04',
        inputStatusExplain: '暂存',
      }),
    ]);
    const getAllPassingScores = vi.fn(async () => []);
    const getSubitemScoreDetails = vi.fn(async () => ({
      params: { zxjxjhh: '2025-2026-2-2', kch: '2023S01004', kxh: '01', kssj: '20260620', kcsxdm: '001' },
      message: '',
      rows: [
        { id: { studentNumber: '20231202051', scoreTypeCode: '001' }, zcj: 84 },
        { id: { studentNumber: '20231202051', scoreTypeCode: '002' }, zcj: 84 },
        { id: { studentNumber: '20231202051', scoreTypeCode: '003' }, zcj: 84 },
        { id: { studentNumber: '20231202052', scoreTypeCode: '001' }, zcj: 81 },
        { id: { studentNumber: '20231202052', scoreTypeCode: '002' }, zcj: 81 },
        { id: { studentNumber: '20231202052', scoreTypeCode: '003' }, zcj: 81 },
      ],
    }));
    const { puppeteer, getNavigatedHtml } = createPuppeteerHarness();
    const service = new HbuJwTermScoresService(
      { ensureAuthenticated },
      { getThisTermScores, getAllPassingScores, getSubitemScoreDetails },
      puppeteer,
    );

    await service.queryTermScores(identity());

    expect(getSubitemScoreDetails).toHaveBeenCalledWith(
      cookieJar(),
      { zxjxjhh: '2025-2026-2-2', kch: '2023S01004', kxh: '01', kssj: '20260620', kcsxdm: '001' },
    );
    expect(getNavigatedHtml()).toContain('已录入2');
    expect(getNavigatedHtml()).toContain('<td class="score-col score">84</td>');
  });

  it('serializes score sources and per-course look requests through the shared session', async () => {
    let releaseTermScores!: () => void;
    let releaseFirstLook!: () => void;
    const termScoresBlocked = new Promise<void>((resolve) => {
      releaseTermScores = resolve;
    });
    const firstLookBlocked = new Promise<void>((resolve) => {
      releaseFirstLook = resolve;
    });
    const rows = [
      thisTermScoreRow({
        id: { courseNumber: 'LOOK001', executiveEducationPlanNumber: '2025-2026-2-2', examtime: '20260620' },
        courseName: '待查课程一',
        inputStatusCode: '04',
        inputStatusExplain: '暂存',
      }),
      thisTermScoreRow({
        id: { courseNumber: 'LOOK002', executiveEducationPlanNumber: '2025-2026-2-2', examtime: '20260621' },
        courseName: '待查课程二',
        inputStatusCode: '04',
        inputStatusExplain: '暂存',
      }),
    ];
    const getThisTermScores = vi.fn(async () => {
      await termScoresBlocked;
      return rows;
    });
    const getAllPassingScores = vi.fn(async () => []);
    const getSubitemScoreDetails = vi.fn()
      .mockImplementationOnce(async (params) => {
        await firstLookBlocked;
        return { params, message: '', rows: [] };
      })
      .mockImplementationOnce(async (params) => ({ params, message: '', rows: [] }));
    const service = new HbuJwTermScoresService(
      { ensureAuthenticated: vi.fn(async () => ({ kind: 'authenticated' as const, cookieJar: cookieJar() })) },
      { getThisTermScores, getAllPassingScores, getSubitemScoreDetails },
      createPuppeteerHarness().puppeteer,
    );

    const query = service.queryTermScores(identity());
    await vi.waitFor(() => expect(getThisTermScores).toHaveBeenCalledTimes(1));
    expect(getAllPassingScores).not.toHaveBeenCalled();
    releaseTermScores();
    await vi.waitFor(() => expect(getSubitemScoreDetails).toHaveBeenCalledTimes(1));
    expect(getSubitemScoreDetails).toHaveBeenCalledTimes(1);
    releaseFirstLook();
    await query;

    expect(getAllPassingScores).toHaveBeenCalledTimes(1);
    expect(getSubitemScoreDetails).toHaveBeenCalledTimes(2);
  });

  it('uses pending raw status look results for recorded term score status', async () => {
    const ensureAuthenticated = vi.fn(async () => ({
      kind: 'authenticated' as const,
      cookieJar: cookieJar(),
    }));
    const getThisTermScores = vi.fn(async () => [
      thisTermScoreRow({
        id: {
          courseNumber: '2023S01004',
          executiveEducationPlanNumber: '2025-2026-2-2',
          examtime: '20260620',
          studentNumber: '20231202051',
        },
        courseName: '编译原理',
        courseScore: '',
        inputStatusCode: '01',
        inputStatusExplain: '尚未录入',
      }),
    ]);
    const getAllPassingScores = vi.fn(async () => []);
    const getSubitemScoreDetails = vi.fn(async () => ({
      params: { zxjxjhh: '2025-2026-2-2', kch: '2023S01004', kxh: '01', kssj: '20260620', kcsxdm: '001' },
      message: '',
      rows: [
        { id: { studentNumber: '20231202051', scoreTypeCode: '001' }, zcj: null },
        { id: { studentNumber: '20231202051', scoreTypeCode: '002' }, zcj: null },
        { id: { studentNumber: '20231202051', scoreTypeCode: '003' }, zcj: null },
      ],
    }));
    const { puppeteer, getNavigatedHtml } = createPuppeteerHarness();
    const service = new HbuJwTermScoresService(
      { ensureAuthenticated },
      { getThisTermScores, getAllPassingScores, getSubitemScoreDetails },
      puppeteer,
    );

    await service.queryTermScores(identity());

    expect(getSubitemScoreDetails).toHaveBeenCalledTimes(1);
    expect(getNavigatedHtml()).toContain('已录入1');
  });

  it('uses look results without primary score rows as pending term score status', async () => {
    const ensureAuthenticated = vi.fn(async () => ({
      kind: 'authenticated' as const,
      cookieJar: cookieJar(),
    }));
    const getThisTermScores = vi.fn(async () => [
      thisTermScoreRow({
        id: {
          courseNumber: '2023S01004',
          executiveEducationPlanNumber: '2025-2026-2-2',
          examtime: '20260620',
          studentNumber: '20231202051',
        },
        courseName: '编译原理',
        courseScore: '',
        inputStatusCode: '04',
        inputStatusExplain: '暂存',
      }),
    ]);
    const getAllPassingScores = vi.fn(async () => []);
    const getSubitemScoreDetails = vi.fn(async () => ({
      params: { zxjxjhh: '2025-2026-2-2', kch: '2023S01004', kxh: '01', kssj: '20260620', kcsxdm: '001' },
      message: '',
      rows: [
        { id: { studentNumber: '20231202051', scoreTypeCode: '002' }, zcj: null },
        { id: { studentNumber: '20231202051', scoreTypeCode: '003' }, zcj: null },
      ],
    }));
    const { puppeteer, getNavigatedHtml } = createPuppeteerHarness();
    const service = new HbuJwTermScoresService(
      { ensureAuthenticated },
      { getThisTermScores, getAllPassingScores, getSubitemScoreDetails },
      puppeteer,
    );

    await service.queryTermScores(identity());

    expect(getNavigatedHtml()).toContain('尚未录入');
    expect(getNavigatedHtml()).not.toContain('已录入0');
  });

  it('queries anonymous term scores without loading all passing scores', async () => {
    const ensureAuthenticated = vi.fn(async () => ({
      kind: 'authenticated' as const,
      cookieJar: cookieJar(),
    }));
    const getThisTermScores = vi.fn(async () => [
      thisTermScoreRow({
        avgcj: '88.2',
        rank: '3/78',
      }),
      thisTermScoreRow({
        id: {
          courseNumber: '2023S01004',
          executiveEducationPlanNumber: '2025-2026-2-2',
          examtime: '20260620',
          studentNumber: '20231202051',
        },
        courseName: '暂存课程',
        courseScore: '84',
        inputStatusCode: '04',
        inputStatusExplain: '暂存',
      }),
    ]);
    const getAllPassingScores = vi.fn();
    const getSubitemScoreDetails = vi.fn(async () => ({
      params: { zxjxjhh: '2025-2026-2-2', kch: '2023S01004', kxh: '01', kssj: '20260620', kcsxdm: '001' },
      message: '',
      rows: [
        { id: { studentNumber: '20231202051', scoreTypeCode: '001' }, zcj: 84 },
      ],
    }));
    const { puppeteer, getNavigatedHtml } = createPuppeteerHarness();
    const service = new HbuJwTermScoresService(
      { ensureAuthenticated },
      { getThisTermScores, getAllPassingScores, getSubitemScoreDetails },
      puppeteer,
    );

    const { reply, contextText } = await service.queryTermScores(identity(), 'anonymous');
    const semantic = JSON.parse(contextText.split('\n')[1]!);
    expect(semantic.rows).toEqual(expect.arrayContaining([expect.objectContaining({ scoreText: '*', gradePointText: '*', rankText: '*', averageText: '88.2' })]));
    expect(contextText).not.toContain('20231202051');
    expect(contextText).not.toContain('3/78');

    expect(extractAtIds(reply)).toEqual(['1405359129']);
    expect(reply).toContainEqual(expect.objectContaining({
      type: 'img', attrs: expect.objectContaining({ src: expect.stringMatching(/^data:image\/png;base64,/) }),
    }));
    expect(getThisTermScores).toHaveBeenCalledWith(cookieJar());
    expect(getAllPassingScores).not.toHaveBeenCalled();
    expect(getSubitemScoreDetails).toHaveBeenCalledTimes(1);
    expect(getNavigatedHtml()).toContain('已录入1');
    expect(getNavigatedHtml()).toContain('<td class="score-col muted">*</td>');
    expect(getNavigatedHtml()).toContain('<td class="point-col muted">*</td>');
    expect(getNavigatedHtml()).toContain('<td class="avg-col num">88.2</td>');
    expect(getNavigatedHtml()).toContain('<td class="rank-col muted">*</td>');
    expect(getNavigatedHtml()).toContain('<td class="delta-col gpa-delta gpa-anonymous">*</td>');
  });

  it('surfaces binding requirements before querying term scores', async () => {
    const ensureAuthenticated = vi.fn(async () => ({
      kind: 'needs_binding' as const,
      reason: '请先发送“教务绑定”。',
    }));
    const getThisTermScores = vi.fn();
    const getAllPassingScores = vi.fn();
    const getSubitemScoreDetails = vi.fn();
    const { puppeteer } = createPuppeteerHarness();
    const service = new HbuJwTermScoresService(
      { ensureAuthenticated },
      { getThisTermScores, getAllPassingScores, getSubitemScoreDetails },
      puppeteer,
    );

    await expect(service.queryTermScores(identity())).rejects.toThrow('请先发送“教务绑定”。');
    expect(getThisTermScores).not.toHaveBeenCalled();
    expect(getAllPassingScores).not.toHaveBeenCalled();
    expect(getSubitemScoreDetails).not.toHaveBeenCalled();
  });
});
