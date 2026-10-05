import { createCanvas } from '@napi-rs/canvas';
import { join } from 'node:path';
import { afterEach, vi } from 'vitest';
import { credentialAad } from '../../../src/plugins/genshin/credential.js';
import {
  apply as applyGenshinPlugin
} from '../../../src/plugins/genshin/index.js';
import {
  type GenshinPreviewCodeInfo
} from '../../../src/plugins/genshin/preview-codes.js';
import { GenshinService } from '../../../src/plugins/genshin/service.js';
import { gachaRecordKey, GenshinStore } from '../../../src/plugins/genshin/store.js';
import {
  GenshinTakumiClient,
  type GenshinDailyNote,
  type GenshinGachaLogItem
} from '../../../src/plugins/genshin/takumi-client.js';
import type {
  DatabaseLike,
  GenshinCookieFields,
  GenshinCredentialPayload,
  GenshinGachaRecord,
  GenshinGameRole,
  OwnerIdentity,
} from '../../../src/plugins/genshin/types.js';
import {
  encryptEnvelopeJson,
  loadOrCreateKek,
  type CredentialKek
} from '../../../src/plugins/shared/credential-crypto.js';
import { createTemporaryDirectory } from '../../support/temporary-directory.js';

vi.mock('koishi', async () => (await import('node:module')).createRequire(import.meta.url)('koishi'));


function apply(ctx: Record<string, any>, config: Parameters<typeof applyGenshinPlugin>[1]): void {
  ctx.nativeFeatureChat ??= {
    registerCapability: vi.fn(() => () => undefined),
    sendReply: vi.fn(async (session, input) => {
      await session.send(input.reply);
      return null;
    }),
  };
  applyGenshinPlugin(ctx as never, config);
}

afterEach(async () => {
  vi.restoreAllMocks();
});

function createTempDir(): string {
  const dir = createTemporaryDirectory('qqbot-genshin-');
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

function identity(overrides: Partial<OwnerIdentity> = {}): OwnerIdentity {
  return {
    ownerKey: 'onebot:1405359129',
    platform: 'onebot',
    qqUserId: '1405359129',
    channelId: 'private:1405359129',
    ...overrides,
  };
}

function role(overrides: Partial<GenshinGameRole> = {}): GenshinGameRole {
  return {
    uid: '100000001',
    region: 'cn_gf01',
    regionName: '天空岛',
    nickname: '旅行者',
    level: 60,
    gameBiz: 'hk4e_cn',
    ...overrides,
  };
}

function extractToken(link: string): string {
  return new URL(link).searchParams.get('token') ?? '';
}

function createService(options: {
  database?: ReturnType<typeof createDatabase>;
  roles?: GenshinGameRole[];
  qrResults?: Array<{ status: 'Init' | 'Scanned' | 'Confirmed' | 'Expired'; cookies?: GenshinCookieFields }>;
  signIn?: ReturnType<typeof vi.fn>;
  fetchDailyNote?: ReturnType<typeof vi.fn>;
  completeAccountTokens?: ReturnType<typeof vi.fn>;
  exchangeCookieToken?: ReturnType<typeof vi.fn>;
  verifyDailyNoteChallenge?: ReturnType<typeof vi.fn>;
  createGachaAuthKey?: ReturnType<typeof vi.fn>;
  fetchGachaLogPage?: ReturnType<typeof vi.fn>;
  now?: () => number;
} = {}) {
  const dir = createTempDir();
  const database = options.database ?? createDatabase();
  const kek = loadOrCreateKek(join(dir, 'kek.key'));
  const passportCookies = { stoken: 'v2_secret', mid: 'mid_secret', account_id: '123456', login_uid: '123456', stuid: '123456' };
  const qrResults = [...(options.qrResults ?? [{ status: 'Confirmed' as const, cookies: passportCookies }])];
  const client = {
    createQrLogin: vi.fn(async () => ({ ticket: 'ticket-secret', url: 'https://user.mihoyo.com/login-platform/mobile.html?tk=ticket-secret#/login/qr' })),
    queryQrLogin: vi.fn(async () => qrResults.shift() ?? { status: 'Confirmed', cookies: passportCookies }),
    completeAccountTokens: options.completeAccountTokens ?? vi.fn(async (cookies: GenshinCookieFields) => ({
      ...cookies,
      cookie_token: 'cookie_token_secret',
      account_id: '123456',
      ltoken: 'ltoken_secret',
      ltuid: '123456',
    })),
    exchangeCookieToken: options.exchangeCookieToken ?? vi.fn(async (cookies: GenshinCookieFields) => ({
      ...cookies,
      cookie_token: 'renewed_cookie_token_secret',
      account_id: '123456',
    })),
    listRoles: vi.fn(async () => options.roles ?? [role()]),
    signIn: options.signIn ?? vi.fn(async () => ({ status: 'ok', retcode: 0, message: 'OK', totalSignDay: 8 })),
    fetchDailyNote: options.fetchDailyNote ?? vi.fn(async () => dailyNote()),
    verifyDailyNoteChallenge: options.verifyDailyNoteChallenge ?? vi.fn(async () => 'verified-challenge'),
    createGachaAuthKey: options.createGachaAuthKey ?? vi.fn(async () => ({ signType: 2, authkeyVer: 1, authkey: 'gacha-authkey-secret' })),
    fetchGachaLogPage: options.fetchGachaLogPage ?? vi.fn(async () => ({ list: [] })),
  };
  const service = new GenshinService(
    new GenshinStore(database as unknown as DatabaseLike),
    client as unknown as GenshinTakumiClient,
    kek,
    {
      bindPagePath: '/genshin/bind',
      publicBaseUrl: 'https://genshin.example',
      bindTokenTtlMs: 600_000,
      statusVerificationPath: '/genshin/bind/status-verification',
      timezone: 'Asia/Shanghai',
    },
    options.now ?? (() => 1_000),
  );
  return { service, database, client, kek };
}

async function completeQrBinding(service: GenshinService, token: string) {
  await service.resolveBindPageChallenge(token);
  const result = await service.pollQrLogin(token);
  if (result.kind !== 'success') throw new Error(`expected successful qr binding, got ${result.kind}`);
  await service.confirmBinding(identity(), result.confirmCode);
  return result;
}

async function seedCredential(args: {
  database: ReturnType<typeof createDatabase>;
  kek: CredentialKek;
  owner?: OwnerIdentity;
  role?: GenshinGameRole;
  payload?: GenshinCredentialPayload;
}) {
  const owner = args.owner ?? identity();
  const selectedRole = args.role ?? role();
  const row = await args.database.create('genshin_credential', {
    ownerKey: owner.ownerKey,
    platform: owner.platform,
    qqUserId: owner.qqUserId,
    serviceId: 'genshin',
    uid: selectedRole.uid,
    region: selectedRole.region,
    regionName: selectedRole.regionName,
    nickname: selectedRole.nickname,
    level: selectedRole.level,
    gameBiz: selectedRole.gameBiz,
    credentialCipher: '',
    credentialMeta: '',
    kekId: args.kek.id,
    alg: 'aes-256-gcm',
    version: 1,
    createdAt: 1_000,
    updatedAt: 1_000,
    lastUsedAt: null,
    lastFailureReason: null,
    revokedAt: null,
  });
  const envelope = encryptEnvelopeJson(
    args.payload ?? { cookies: { stoken: 'v2_secret', mid: 'mid_secret', stuid: '123456' } },
    credentialAad(owner.ownerKey, Number(row.id)),
    args.kek,
  );
  await args.database.set('genshin_credential', { id: row.id }, {
    credentialCipher: envelope.cipherText,
    credentialMeta: envelope.meta,
  });
  return row;
}

function gachaItem(overrides: Partial<GenshinGachaLogItem> = {}): GenshinGachaLogItem {
  return {
    gachaType: '301',
    itemId: '10000002',
    count: '1',
    time: '2026-07-08 19:30:00',
    name: '神里绫华',
    itemType: '角色',
    rankType: '5',
    id: '1000000000000000001',
    ...overrides,
  };
}

function gachaRecord(overrides: Partial<GenshinGachaRecord> = {}): GenshinGachaRecord {
  const base = {
    id: 1,
    recordKey: gachaRecordKey('100000001', 'cn_gf01', '1000000000000000001'),
    ownerKey: 'onebot:1405359129',
    uid: '100000001',
    region: 'cn_gf01',
    gachaType: '301' as const,
    uigfGachaType: '301' as const,
    recordId: '1000000000000000001',
    itemId: '10000002',
    name: '神里绫华',
    itemType: '角色',
    rankType: '5',
    count: '1',
    time: '2026-07-08 19:30:00',
    createdAt: 1_000,
  };
  return { ...base, ...overrides };
}

function dailyNote(overrides: Partial<GenshinDailyNote> = {}): GenshinDailyNote {
  return {
    currentResin: 172,
    maxResin: 200,
    resinRecoverySeconds: 13_440,
    finishedTaskNum: 4,
    totalTaskNum: 4,
    isExtraTaskRewardReceived: true,
    remainResinDiscountNum: 2,
    resinDiscountNumLimit: 3,
    currentExpeditionNum: 5,
    maxExpeditionNum: 5,
    expeditions: [
      {
        avatarSideIcon: 'https://upload-bbs.mihoyo.com/game_record/genshin/character_side_icon/UI_AvatarIcon_Side_Ayaka.png',
        status: 'Finished',
        remainedSeconds: 0,
      },
      {
        avatarSideIcon: 'https://upload-bbs.mihoyo.com/game_record/genshin/character_side_icon/UI_AvatarIcon_Side_Amber.png',
        status: 'Ongoing',
        remainedSeconds: 3_780,
      },
    ],
    currentHomeCoin: 2_180,
    maxHomeCoin: 2_400,
    homeCoinRecoverySeconds: 6_600,
    transformer: {
      obtained: true,
      reached: false,
      day: 1,
      hour: 3,
      minute: 20,
      second: 0,
    },
    ...overrides,
  };
}

function previewCodeInfo(overrides: Partial<GenshinPreviewCodeInfo> = {}): GenshinPreviewCodeInfo {
  return {
    actId: 'ea202607241851454675',
    sourceUrl: 'https://webstatic.mihoyo.com/bbs/event/live/index.html?act_id=ea202607241851454675',
    previewTitle: '《原神》7.0版本「无神怜爱的雪国」前瞻特别节目',
    versionTitle: '《原神》7.0版本前瞻特别节目',
    liveTitle: '原神7.0前瞻',
    liveStartAt: Date.parse('2026-07-31T20:00:00+08:00'),
    liveEndAt: Date.parse('2026-07-31T21:30:00+08:00'),
    liveEnded: true,
    expirationText: '兑换码将于8月3日12:00过期，请及时兑换~',
    expiresAt: Date.parse('2026-08-03T12:00:00+08:00'),
    codes: [
      { code: '无神怜爱的雪国', rewards: '原石*100 精锻用魔矿*10' },
      { code: '欢迎来到至冬', rewards: '原石*100 大英雄的经验*5' },
      { code: '冰中雪影奥黛塔', rewards: '原石*100 摩拉*50000' },
    ],
    ...overrides,
  };
}

function createPuppeteerHarness() {
  let navigatedHtml = '';
  const screenshotPng = createHarnessPng();
  const element = {
    boundingBox: vi.fn(async () => ({ x: 0, y: 0, width: 1320, height: 820 })),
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

function renderMessageContent(content: unknown): string {
  if (Array.isArray(content)) return content.map((part) => String(part)).join('');
  return String(content ?? '');
}

function extractAtIds(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  return content
    .filter((part): part is { type: string; attrs?: { id?: string } } => typeof part === 'object' && part !== null && (part as { type?: unknown }).type === 'at')
    .map((part) => String(part.attrs?.id ?? ''))
    .filter(Boolean);
}

function previewPostsPayload(): unknown {
  return {
    retcode: 0,
    message: 'OK',
    data: {
      list: [
        {
          post: {
            post: {
              subject: '《原神》7.0版本「无神怜爱的雪国」前瞻特别节目预告',
              structured_content: JSON.stringify([
                {
                  insert: '米游社直播间',
                  attributes: {
                    link: 'https://webstatic.mihoyo.com/bbs/event/live/index.html?act_id=ea202607241851454675&mhy_presentation_style=fullscreen&game_biz=hk4e',
                  },
                },
              ]),
              created_at: 1_785_297_612,
            },
          },
        },
      ],
    },
  };
}

function previewLivePayload(): unknown {
  return {
    retcode: 0,
    message: 'OK',
    data: {
      game: 'hk4e',
      live: {
        title: '原神7.0前瞻',
        start: '2026-07-31 20:00:00',
        end: '2026-07-31 21:30:00',
        is_end: true,
        code_ver: '340cd7',
      },
      streamer: {
        aid: '75276539',
      },
      template: JSON.stringify({
        appTitle: '《原神》7.0版本前瞻特别节目',
        codeTipText: '兑换码将于8月3日12:00过期，请及时兑换~',
      }),
    },
  };
}

function previewCodesPayload(): Array<{ title: string; code: string }> {
  return [
    { title: '<p>原石*<span>100</span> 精锻用魔矿*<span>10</span></p>', code: '无神怜爱的雪国' },
    { title: '<p>原石*<span>100</span> 大英雄的经验*<span>5</span></p>', code: '欢迎来到至冬' },
    { title: '<p>原石*<span>100</span> 摩拉*<span>50000</span></p>', code: '冰中雪影奥黛塔' },
  ];
}

function createPreviewCodeFetch(options: {
  codes?: Array<{ title: string; code: string }>;
  liveResponse?: unknown;
} = {}) {
  return vi.fn(async (input: string | URL | Request, _init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    if (url.hostname === 'bbs-api.mihoyo.com') return jsonResponse(previewPostsPayload());
    if (url.pathname === '/event/miyolive/index') return jsonResponse(options.liveResponse ?? previewLivePayload());
    if (url.pathname === '/event/miyolive/refreshCode') {
      return jsonResponse({
        retcode: 0,
        message: 'OK',
        data: { code_list: options.codes ?? previewCodesPayload() },
      });
    }
    throw new Error(`unexpected preview code URL: ${url.href}`);
  });
}

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

export { apply, completeQrBinding, createDatabase, createPreviewCodeFetch, createPuppeteerHarness, createService, createTempDir, dailyNote, extractAtIds, extractToken, gachaItem, gachaRecord, identity, jsonResponse, previewCodeInfo, previewCodesPayload, previewPostsPayload, renderMessageContent, role, seedCredential };
