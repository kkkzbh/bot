import { createCanvas } from '@napi-rs/canvas';
import { h } from 'koishi';
import { join } from 'node:path';
import { afterEach, vi } from 'vitest';
import { loadOrCreateKek } from '../../../src/plugins/hbu-jw/crypto.js';
import {
  apply as applyHbuJwPlugin
} from '../../../src/plugins/hbu-jw/index.js';
import {
  HbuJwHttpClient,
  type HbuJwCasChallenge,
  type HbuJwLoginResult,
  type HbuJwLoginStartResult
} from '../../../src/plugins/hbu-jw/jw-client.js';
import { HbuJwService } from '../../../src/plugins/hbu-jw/service.js';
import { HbuJwStore } from '../../../src/plugins/hbu-jw/store.js';
import type {
  DatabaseLike,
  HbuJwExamPlanEvent,
  HbuJwScoreRow,
  HbuJwThisSemesterSchedule,
  HbuJwThisTermScoreRow,
  OwnerIdentity,
  SerializedCookieJar,
} from '../../../src/plugins/hbu-jw/types.js';
import { commandContext, commandHandler } from '../../support/koishi-command-fixture.js';
import { createTemporaryDirectory } from '../../support/temporary-directory.js';

vi.mock('koishi', async () => (await import('node:module')).createRequire(import.meta.url)('koishi'));


function apply(ctx: Record<string, any>, config: Parameters<typeof applyHbuJwPlugin>[1]): void {
  ctx.nativeFeatureChat ??= {
    registerCapability: vi.fn(() => () => undefined),
    sendReply: vi.fn(async (session, input) => {
      await session.send(input.reply);
      return null;
    }),
  };
  ctx.chatluna ??= {
    platform: { registerTool: vi.fn(() => () => undefined) },
    registerAllowReplyResolver: vi.fn(() => () => undefined),
  };
  ctx.chatluna_storage ??= {
    createTempFile: vi.fn(async () => ({ id: 'test-asset', url: 'asset://test-guidance-card' })),
  };
  applyHbuJwPlugin(ctx as never, config);
}

afterEach(async () => {
  vi.restoreAllMocks();
});

// The deployed plugin filter admits private chats and the enabled group 100.
const enabledInGroup100 = (session: { isDirect?: boolean; guildId?: string }) => session.isDirect === true || session.guildId === '100';

/** Loads the plugin into a real command registry with upstream queries observed. */
function createCommandHarness(filter = enabledInGroup100) {
  const dir = createTempDir();
  const database = createDatabase();
  const { puppeteer, getNavigatedHtml } = createPuppeteerHarness();
  const queries = [
    'getAllPassingScores', 'getThisTermScores', 'getThisSemesterSchedule',
    'getCourseSelectionResult', 'getExamSchedule',
  ] as const;
  const querySpies = queries.map((name) => vi.spyOn(HbuJwHttpClient.prototype, name));
  const ctx = commandContext({
    baseDir: dir, database, model: { extend: vi.fn() },
    server: { get: vi.fn(), post: vi.fn() }, on: vi.fn(), puppeteer,
  }, filter);
  apply(ctx, {
    bindPagePath: '/jw/bind', publicBaseUrl: 'https://bot.example',
    credentialKekPath: join(dir, 'kek.key'),
  });
  return { handler: commandHandler(ctx), database, queries: querySpies, puppeteer, getNavigatedHtml };
}

const groupMessage = (content: string, guildId = '100', atSelf = true) => ({
  platform: 'onebot', userId: '1405359129', channelId: `group:${guildId}`, guildId,
  content, stripped: { content, atSelf }, send: vi.fn(),
});

const privateMessage = (content: string) => ({
  platform: 'onebot', userId: '1405359129', channelId: 'private:1405359129', isDirect: true,
  content, send: vi.fn(),
});

function createTempDir(): string {
  const dir = createTemporaryDirectory('qqbot-hbu-jw-');
  return dir;
}

function createDatabase(seed: Record<string, Record<string, any>[]> = {}) {
  const tables = new Map<string, Record<string, any>[]>(Object.entries(seed).map(([table, rows]) => [table, [...rows]]));
  const autoIds = new Map<string, number>();
  const getRows = (table: string) => tables.get(table) ?? [];
  const setRows = (table: string, rows: Record<string, any>[]) => tables.set(table, rows);
  const matches = (row: Record<string, any>, query: Record<string, any>) =>
    Object.entries(query).every(([key, value]) => {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        if ('$lte' in value) return Number(row[key]) <= Number((value as any).$lte);
        if ('$in' in value) return Array.isArray((value as any).$in) && (value as any).$in.includes(row[key]);
      }
      return row[key] === value;
    });
  return {
    tables,
    get: vi.fn(async (table: string, query: Record<string, any>) => getRows(table).filter((row) => matches(row, query))),
    create: vi.fn(async (table: string, row: Record<string, any>) => {
      const nextId = (autoIds.get(table) ?? 0) + 1;
      autoIds.set(table, nextId);
      const created = row.id == null ? { id: nextId, ...row } : { ...row };
      setRows(table, [...getRows(table), created]);
      return created;
    }),
    set: vi.fn(async (table: string, query: Record<string, any>, patch: Record<string, any>) => {
      setRows(table, getRows(table).map((row) => (matches(row, query) ? { ...row, ...patch } : row)));
    }),
    remove: vi.fn(async (table: string, query: Record<string, any>) => {
      setRows(table, getRows(table).filter((row) => !matches(row, query)));
    }),
  };
}

function renderMessageContent(content: unknown): string {
  const serialized = Array.isArray(content) ? content.join('') : String(content ?? '');
  return h.select(h.parse(serialized), 'text').map((element) => element.attrs.content).join('');
}

function extractAtIds(content: unknown): string[] {
  const elements = Array.isArray(content) ? content : [content];
  return elements
    .filter((element): element is { type: string; attrs?: { id?: unknown } } =>
      Boolean(element && typeof element === 'object' && (element as { type?: unknown }).type === 'at'))
    .map((element) => String(element.attrs?.id ?? ''));
}

function identity(overrides: Partial<OwnerIdentity> = {}): OwnerIdentity {
  return {
    ownerKey: 'onebot:1405359129',
    platform: 'onebot',
    qqUserId: '1405359129',
    channelId: 'group:100',
    ...overrides,
  };
}

function extractToken(link: string): string {
  return new URL(link).searchParams.get('token') ?? '';
}

function cookieJar(sessionId: string | null = 'abc'): SerializedCookieJar {
  return {
    version: 4,
    transport: 'direct',
    origin: 'https://zhjw.hbu.cn',
    studentId: '20231202051',
    cookies: sessionId === null ? [] : [{ name: 'JSESSIONID', value: sessionId }],
  };
}

function createService(options: {
  database?: ReturnType<typeof createDatabase>;
  now?: () => number;
  validate?: (cookieJar: SerializedCookieJar) => Promise<boolean>;
  login?: (username: string, password: string) => Promise<{ kind: 'authenticated'; cookieJar: SerializedCookieJar; casSession?: HbuJwLoginResult['casSession']; casAuthenticatedAt?: number }>;
  beginLogin?: (username: string, password: string, existingCasSession?: HbuJwLoginResult['casSession'], existingCasAuthenticatedAt?: number) => Promise<HbuJwLoginStartResult>;
  completeSmsLogin?: (challenge: HbuJwCasChallenge, password: string, code: string) => Promise<HbuJwLoginResult>;
  resendSmsCode?: (challenge: HbuJwCasChallenge) => Promise<number>;
  casSessionTtlMs?: number;
  usesSharedBroker?: boolean;
} = {}) {
  const dir = createTempDir();
  const database = options.database ?? createDatabase();
  const login = vi.fn(options.login ?? (async () => ({
    kind: 'authenticated' as const,
    cookieJar: cookieJar(),
    casSession: { version: 1 as const, cookies: [{ name: 'CASTGC', value: 'tgt-test' }] },
    casAuthenticatedAt: 1_000,
  })));
  const beginLogin = vi.fn(options.beginLogin ?? login);
  const completeSmsLogin = vi.fn(options.completeSmsLogin ?? (async () => ({
    kind: 'authenticated' as const,
    cookieJar: cookieJar(),
    casSession: { version: 1 as const, cookies: [{ name: 'CASTGC', value: 'tgt-test' }] },
    casAuthenticatedAt: 1_000,
  })));
  const resendSmsCode = vi.fn(options.resendSmsCode ?? (async () => 121_000));
  const validate = vi.fn(options.validate ?? (async () => true));
  const prepareSession = vi.fn((cookieJar: SerializedCookieJar) => cookieJar);
  const usesSharedBroker = vi.fn(() => options.usesSharedBroker === true);
  const service = new HbuJwService(
    new HbuJwStore(database as unknown as DatabaseLike),
    { login, beginLogin, completeSmsLogin, resendSmsCode, validate, prepareSession, usesSharedBroker } as never,
    loadOrCreateKek(join(dir, 'kek.key')),
    {
      bindPagePath: '/jw/bind',
      publicBaseUrl: 'https://bot.example',
      bindTokenTtlMs: 600_000,
      autoReloginEnabled: true,
      casSessionTtlMs: options.casSessionTtlMs ?? 259_200_000,
    },
    options.now ?? (() => 1_000),
  );
  return { service, database, login: beginLogin, completeSmsLogin, resendSmsCode, validate, prepareSession, usesSharedBroker };
}

function scoreRow(overrides: Partial<HbuJwScoreRow> = {}): HbuJwScoreRow {
  return {
    id: { courseNumber: '2023D00001' },
    courseName: '程序设计',
    credit: '3',
    gradePointScore: 4.5,
    courseAttributeCode: '001',
    courseAttributeName: '必修',
    academicYearCode: '2023-2024',
    termName: '秋',
    ...overrides,
  };
}

function allPassingScoresPayload(rows: HbuJwScoreRow[]) {
  return {
    lnList: [
      {
        cjList: rows,
      },
    ],
    state: 'ok',
    zxjxjhh: '2023',
  };
}

function thisTermScoreRow(overrides: Partial<HbuJwThisTermScoreRow> = {}): HbuJwThisTermScoreRow {
  return {
    id: {
      courseNumber: '2023S01003',
      executiveEducationPlanNumber: '2025-2026-2-2',
      examtime: '1',
      studentNumber: '20231202051',
    },
    coureSequenceNumber: '01',
    courseName: '软件工程',
    credit: 3,
    coursePropertyCode: '001',
    coursePropertyName: '必修',
    courseScore: '97',
    gradePoint: 4.5,
    examTypeName: '考试',
    inputStatusCode: '05',
    inputStatusExplain: '确定',
    avgcj: '88.2',
    rank: '3/78',
    maxcj: '99',
    mincj: '61',
    unpassedReasonExplain: '',
    englishCourseName: 'Software Engineering',
    termName: '春',
    ...overrides,
  };
}

function thisTermScoresPayload(rows: HbuJwThisTermScoreRow[]) {
  return [
    {
      state: '0',
      list: rows,
    },
  ];
}

function examPlanEvent(overrides: Partial<HbuJwExamPlanEvent> = {}): HbuJwExamPlanEvent {
  return {
    title: '软件工程\n09:30-11:00\n七一路校区\n七一路校区A5座\n101\n',
    start: '2026-06-29',
    color: '#ABBAC3',
    ...overrides,
  };
}

function thisSemesterSchedulePayload() {
  return {
    allUnits: 22.3,
    dateList: [
      {
        programPlanName: '2023级计算机科学与技术专业人才培养方案',
        totalUnits: 22.3,
        selectCourseList: [
          {
            id: {
              executiveEducationPlanNumber: '2025-2026-2-2',
              coureNumber: '2023S01003',
              coureSequenceNumber: '01',
            },
            courseName: '软件工程',
            unit: 2,
            coursePropertiesName: '必修',
            courseCategoryName: '学科(专业)基础课',
            examTypeName: '考试',
            attendClassTeacher: '罗文劼* ',
            selectCourseStatusName: '选中',
            timeAndPlaceList: [
              {
                classDay: 1,
                classSessions: 1,
                continuingSession: 2,
                classWeek: '110000000000000000000000',
                weekDescription: '1-2周',
                campusName: '七一路校区',
                teachingBuildingName: 'A5座',
                classroomName: '312',
              },
              {
                classDay: 2,
                classSessions: 7,
                continuingSession: 2,
                classWeek: '010000000000000000000000',
                weekDescription: '第2周',
                campusName: '七一路校区',
                teachingBuildingName: 'A5座',
                classroomName: '312',
              },
            ],
          },
          {
            id: {
              executiveEducationPlanNumber: '2025-2026-2-2',
              coureNumber: '2023S01004',
              coureSequenceNumber: '01',
            },
            courseName: '编译原理',
            unit: 3,
            coursePropertiesName: '必修',
            courseCategoryName: '学科(专业)基础课',
            examTypeName: '考试',
            attendClassTeacher: '刘海博* ',
            selectCourseStatusName: '选中',
            timeAndPlaceList: [
              {
                classDay: 4,
                classSessions: 1,
                continuingSession: 2,
                classWeek: '001000000000000000000000',
                weekDescription: '第3周',
                campusName: '七一路校区',
                teachingBuildingName: 'A2座',
                classroomName: '104',
              },
            ],
          },
          {
            id: {
              executiveEducationPlanNumber: '2025-2026-2-2',
              coureNumber: '2023S09999',
              coureSequenceNumber: '01',
            },
            courseName: '未安排课程',
            unit: 1,
            coursePropertiesName: '任选',
            courseCategoryName: '通识课',
            examTypeName: '',
            attendClassTeacher: '王老师* ',
            selectCourseStatusName: '选中',
            timeAndPlaceList: null,
          },
        ],
      },
    ],
  };
}

function thisSemesterSchedule(): HbuJwThisSemesterSchedule {
  return {
    executiveEducationPlanNumber: '2025-2026-2-2',
    programPlanName: '2023级计算机科学与技术专业人才培养方案',
    totalUnits: 22.3,
    courses: [
      {
        courseNumber: '2023S01003',
        sequenceNumber: '01',
        executiveEducationPlanNumber: '2025-2026-2-2',
        courseName: '软件工程',
        unit: 2,
        coursePropertiesName: '必修',
        courseCategoryName: '学科(专业)基础课',
        examTypeName: '考试',
        teacherName: '罗文劼*',
        selectCourseStatusName: '选中',
        timeAndPlaceList: [
          {
            classDay: 1,
            classSessions: 1,
            continuingSession: 2,
            classWeek: '110000000000000000000000',
            weekDescription: '1-2周',
            campusName: '七一路校区',
            teachingBuildingName: 'A5座',
            classroomName: '312',
          },
          {
            classDay: 2,
            classSessions: 7,
            continuingSession: 2,
            classWeek: '010000000000000000000000',
            weekDescription: '第2周',
            campusName: '七一路校区',
            teachingBuildingName: 'A5座',
            classroomName: '312',
          },
        ],
      },
      {
        courseNumber: '2023S01004',
        sequenceNumber: '01',
        executiveEducationPlanNumber: '2025-2026-2-2',
        courseName: '编译原理',
        unit: 3,
        coursePropertiesName: '必修',
        courseCategoryName: '学科(专业)基础课',
        examTypeName: '考试',
        teacherName: '刘海博*',
        selectCourseStatusName: '选中',
        timeAndPlaceList: [
          {
            classDay: 4,
            classSessions: 1,
            continuingSession: 2,
            classWeek: '001000000000000000000000',
            weekDescription: '第3周',
            campusName: '七一路校区',
            teachingBuildingName: 'A2座',
            classroomName: '104',
          },
        ],
      },
      {
        courseNumber: '2023S09999',
        sequenceNumber: '01',
        executiveEducationPlanNumber: '2025-2026-2-2',
        courseName: '未安排课程',
        unit: 1,
        coursePropertiesName: '任选',
        courseCategoryName: '通识课',
        examTypeName: '',
        teacherName: '王老师*',
        selectCourseStatusName: '选中',
        timeAndPlaceList: [],
      },
    ],
  };
}

function crowdedSemesterSchedule(): HbuJwThisSemesterSchedule {
  return {
    executiveEducationPlanNumber: '2025-2026-2-2',
    programPlanName: '2023级计算机科学与技术专业人才培养方案',
    totalUnits: 5,
    courses: [
      {
        courseNumber: '2023S02001',
        sequenceNumber: '02',
        executiveEducationPlanNumber: '2025-2026-2-2',
        courseName: '模式识别与机器学习',
        unit: 2,
        coursePropertiesName: '必修',
        courseCategoryName: '学科(专业)基础课',
        examTypeName: '考试',
        teacherName: '彭锦佳*',
        selectCourseStatusName: '选中',
        timeAndPlaceList: [
          {
            classDay: 1,
            classSessions: 3,
            continuingSession: 2,
            classWeek: '111111111111111110000000',
            weekDescription: '1-17周',
            campusName: '七一路校区',
            teachingBuildingName: 'C1座',
            classroomName: '32',
          },
        ],
      },
      {
        courseNumber: '2023S02002',
        sequenceNumber: '01',
        executiveEducationPlanNumber: '2025-2026-2-2',
        courseName: '数字图像处理实验',
        unit: 3,
        coursePropertiesName: '必修',
        courseCategoryName: '学科(专业)基础课',
        examTypeName: '考查',
        teacherName: '杨文柱*',
        selectCourseStatusName: '选中',
        timeAndPlaceList: [
          {
            classDay: 1,
            classSessions: 3,
            continuingSession: 2,
            classWeek: '111111111111111110000000',
            weekDescription: '1-17周',
            campusName: '七一路校区',
            teachingBuildingName: 'C1座',
            classroomName: '32',
          },
        ],
      },
    ],
  };
}

function mixedCrowdedSemesterSchedule(): HbuJwThisSemesterSchedule {
  const schedule = crowdedSemesterSchedule();
  return {
    ...schedule,
    courses: [
      ...schedule.courses,
      {
        courseNumber: '2023S03001',
        sequenceNumber: '01',
        executiveEducationPlanNumber: '2025-2026-2-2',
        courseName: '课程甲',
        unit: 1,
        coursePropertiesName: '必修',
        courseCategoryName: '学科(专业)基础课',
        examTypeName: '考查',
        teacherName: '甲老师*',
        selectCourseStatusName: '选中',
        timeAndPlaceList: [
          {
            classDay: 2,
            classSessions: 5,
            continuingSession: 2,
            classWeek: '111111111111111110000000',
            weekDescription: '1-17周',
            campusName: '七一路校区',
            teachingBuildingName: 'A1座',
            classroomName: '101',
          },
        ],
      },
      {
        courseNumber: '2023S03002',
        sequenceNumber: '01',
        executiveEducationPlanNumber: '2025-2026-2-2',
        courseName: '课程乙',
        unit: 1,
        coursePropertiesName: '必修',
        courseCategoryName: '学科(专业)基础课',
        examTypeName: '考查',
        teacherName: '乙老师*',
        selectCourseStatusName: '选中',
        timeAndPlaceList: [
          {
            classDay: 2,
            classSessions: 5,
            continuingSession: 2,
            classWeek: '111111111111111110000000',
            weekDescription: '1-17周',
            campusName: '七一路校区',
            teachingBuildingName: 'A1座',
            classroomName: '101',
          },
        ],
      },
      {
        courseNumber: '2023S03003',
        sequenceNumber: '01',
        executiveEducationPlanNumber: '2025-2026-2-2',
        courseName: '课程丙',
        unit: 1,
        coursePropertiesName: '必修',
        courseCategoryName: '学科(专业)基础课',
        examTypeName: '考查',
        teacherName: '丙老师*',
        selectCourseStatusName: '选中',
        timeAndPlaceList: [
          {
            classDay: 2,
            classSessions: 5,
            continuingSession: 2,
            classWeek: '111111111111111110000000',
            weekDescription: '1-17周',
            campusName: '七一路校区',
            teachingBuildingName: 'A1座',
            classroomName: '101',
          },
        ],
      },
    ],
  };
}

function createPuppeteerHarness() {
  let navigatedHtml = '';
  const screenshotPng = createHarnessPng();
  const element = {
    boundingBox: vi.fn(async () => ({ x: 0, y: 0, width: 1536, height: 1008 })),
  };
  const page = {
    setViewport: vi.fn(async () => undefined),
    goto: vi.fn(async (url: string) => {
      const { readFileSync } = await import('node:fs');
      const { fileURLToPath } = await import('node:url');
      navigatedHtml = readFileSync(fileURLToPath(url), 'utf8');
    }),
    waitForSelector: vi.fn(async () => undefined),
    $: vi.fn(async () => element),
    screenshot: vi.fn(async () => screenshotPng),
    close: vi.fn(async () => undefined),
  };
  return {
    page,
    puppeteer: {
      page: vi.fn(async () => page),
    },
    getNavigatedHtml: () => navigatedHtml,
  };
}

function createHarnessPng(): Buffer {
  const canvas = createCanvas(4, 4);
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, 4, 4);
  return canvas.toBuffer('image/png');
}

export { allPassingScoresPayload, apply, cookieJar, createCommandHarness, createDatabase, createPuppeteerHarness, createService, createTempDir, crowdedSemesterSchedule, examPlanEvent, extractAtIds, extractToken, groupMessage, identity, mixedCrowdedSemesterSchedule, privateMessage, renderMessageContent, scoreRow, thisSemesterSchedule, thisSemesterSchedulePayload, thisTermScoreRow, thisTermScoresPayload };
