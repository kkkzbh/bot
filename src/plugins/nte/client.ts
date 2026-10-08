import { createCipheriv, createHash, randomBytes, randomInt } from 'node:crypto';
import type { NteRole } from './contracts.js';

export const NTE_GAME_ID = '1289';
export const NTE_COMMUNITY_ID = '2';

const LAOHU_BASE_URL = 'https://user.laohu.com';
const LAOHU_APP_ID = '10550';
const LAOHU_APP_KEY = '89155cc4e8634ec5b1b6364013b23e3e';
const LAOHU_SDK_VERSION = '4.273.0';
const LAOHU_PACKAGE = 'com.pwrd.htassistant';
const LAOHU_VERSION_CODE = '12';
const LAOHU_USER_AGENT = 'okhttp/4.9.0';
const LAOHU_SMS_TYPE = '16';
const LAOHU_AREA_CODE_ID = '1';
const LAOHU_DEVICE = {
  deviceType: 'Pixel 6',
  deviceModel: 'Pixel 6',
  deviceName: 'Pixel 6',
  deviceSys: 'Android 14',
};

const TAJIDUO_BASE_URL = 'https://bbs-api.tajiduo.com';
const TAJIDUO_USER_CENTER_APP_ID = '10551';
const TAJIDUO_DS_SALT = 'pUds3dfMkl';
const TAJIDUO_USER_AGENT = 'okhttp/4.12.0';
const DS_NONCE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const DEFAULT_TIMEOUT_MS = 15_000;
const AUTH_FAILURE_STATUSES = new Set([401, 402, 403]);

export type NteProviderPhase =
  | 'sms_send'
  | 'sms_check'
  | 'laohu_login'
  | 'tajiduo_login'
  | 'refresh'
  | 'roles'
  | 'home'
  | 'characters'
  | 'areas'
  | 'achievements'
  | 'houses'
  | 'vehicles'
  | 'gacha'
  | 'sign_state'
  | 'sign_rewards'
  | 'game_sign'
  | 'community_sign_state'
  | 'community_sign';

const PHASE_LABELS: Record<NteProviderPhase, string> = {
  sms_send: '发送短信验证码',
  sms_check: '校验短信验证码',
  laohu_login: '老虎账号登录',
  tajiduo_login: '塔吉多登录',
  refresh: '刷新塔吉多登录状态',
  roles: '读取游戏角色',
  home: '读取角色主页',
  characters: '读取角色详情',
  areas: '读取探索进度',
  achievements: '读取成就进度',
  houses: '读取房产',
  vehicles: '读取载具',
  gacha: '读取抽卡统计',
  sign_state: '读取游戏签到状态',
  sign_rewards: '读取游戏签到奖励',
  game_sign: '游戏签到',
  community_sign_state: '读取社区签到状态',
  community_sign: '社区签到',
};

/** Local failure codes; upstream failures carry the provider's own `code` value instead. */
export type NteLocalFailureCode = 'timeout' | 'network' | 'invalid_response' | 'role_mismatch' | 'account_mismatch' | 'unexpected_redirect' | 'response_size';

const LOCAL_CODE_LABELS: Record<NteLocalFailureCode, string> = {
  timeout: '请求超时',
  network: '网络错误',
  invalid_response: '响应格式异常',
  role_mismatch: '返回的游戏角色与当前选择不一致',
  account_mismatch: '返回的塔吉多账号与当前绑定不一致',
  unexpected_redirect: '认证接口返回了意外重定向',
  response_size: '接口响应超过允许大小',
};

/**
 * A Laohu/Tajiduo failure. The message is safe to show users; it never contains request
 * credentials or response bodies. `cause` keeps only the underlying error's name and message.
 */
export class NteProviderError extends Error {
  readonly phase: NteProviderPhase;
  readonly status: number | null;
  readonly code: string | null;

  constructor(phase: NteProviderPhase, details: { status?: number | null; code?: string | null; cause?: unknown } = {}) {
    const status = details.status ?? null;
    const code = details.code ?? null;
    super(providerMessage(phase, status, code), details.cause === undefined ? undefined : { cause: sanitizeCause(details.cause) });
    this.name = 'NteProviderError';
    this.phase = phase;
    this.status = status;
    this.code = code;
  }

  /** Tajiduo reports a revoked or displaced session as HTTP or provider code 401/402/403. */
  get authFailure(): boolean {
    return (this.status !== null && AUTH_FAILURE_STATUSES.has(this.status))
      || (this.code !== null && AUTH_FAILURE_STATUSES.has(Number(this.code)));
  }
}

function providerMessage(phase: NteProviderPhase, status: number | null, code: string | null): string {
  const details: string[] = [];
  if (status !== null) details.push(`HTTP ${status}`);
  if (code !== null) details.push(code in LOCAL_CODE_LABELS ? LOCAL_CODE_LABELS[code as NteLocalFailureCode] : `上游代码 ${code}`);
  return `${PHASE_LABELS[phase]}失败${details.length ? `（${details.join('，')}）` : ''}`;
}

function sanitizeCause(cause: unknown): Error {
  if (cause instanceof Error) return Object.assign(new Error(cause.message.slice(0, 200)), { name: cause.name });
  return new Error(typeof cause);
}

export interface NteClientOptions {
  appVersion: string;
  requestIntervalMs: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

export interface NteLaohuAccount {
  userId: string;
  token: string;
}

export interface NteTokens {
  accessToken: string;
  refreshToken: string;
}

export interface NteSession extends NteTokens {
  centerUid: string;
}

export interface NteAuth {
  accessToken: string;
  deviceId: string;
}

export interface NteGameRoles {
  /** The account's upstream primary role; null when the provider reports 0 (none chosen). */
  bindRoleId: string | null;
  roles: NteRole[];
}

type JsonRecord = Record<string, unknown>;

export class NteClient {
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private paceChain: Promise<void> = Promise.resolve();
  private lastRequestAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly options: NteClientOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  static createDeviceId(): string {
    return `HT${randomBytes(7).toString('hex').toUpperCase()}`;
  }

  async sendSms(deviceId: string, phone: string): Promise<void> {
    await this.laohu('sms_send', '/m/newApi/sendPhoneCaptchaWithOutLogin', {
      ...this.laohuFields(deviceId, false),
      cellphone: phone,
      areaCodeId: LAOHU_AREA_CODE_ID,
      type: LAOHU_SMS_TYPE,
    });
  }

  /** Checks the SMS code, then performs Laohu's SMS login with the AES-encrypted phone and code. */
  async loginBySms(deviceId: string, phone: string, smsCode: string): Promise<NteLaohuAccount> {
    await this.laohu('sms_check', '/m/newApi/checkPhoneCaptchaWithOutLogin', {
      ...this.laohuFields(deviceId, false),
      cellphone: phone,
      captcha: smsCode,
    });
    const result = expectRecord('laohu_login', await this.laohu('laohu_login', '/openApi/sms/new/login', {
      ...this.laohuFields(deviceId, true),
      cellphone: laohuEncrypt(phone),
      captcha: laohuEncrypt(smsCode),
      areaCodeId: LAOHU_AREA_CODE_ID,
      type: LAOHU_SMS_TYPE,
    }));
    const userId = result.userId;
    const token = result.token;
    if (!isPositiveIntegerId(userId) || typeof token !== 'string' || !token) throw invalid('laohu_login');
    return { userId: String(userId), token };
  }

  async userCenterLogin(deviceId: string, laohu: NteLaohuAccount): Promise<NteSession> {
    const data = expectRecord('tajiduo_login', await this.tajiduo('tajiduo_login', 'POST', '/usercenter/api/login', {
      headers: this.tajiduoHeaders(deviceId, ''),
      form: { token: laohu.token, userIdentity: laohu.userId, appId: TAJIDUO_USER_CENTER_APP_ID },
    }));
    const tokens = parseTokens('tajiduo_login', data);
    if (!isPositiveIntegerId(data.uid)) throw invalid('tajiduo_login');
    return { ...tokens, centerUid: String(data.uid) };
  }

  async refresh(deviceId: string, refreshToken: string): Promise<NteTokens> {
    const data = expectRecord('refresh', await this.tajiduo('refresh', 'POST', '/usercenter/api/refreshToken', {
      headers: this.tajiduoHeaders(deviceId, refreshToken),
    }));
    return parseTokens('refresh', data);
  }

  async gameRoles(auth: NteAuth): Promise<NteGameRoles> {
    const data = expectRecord('roles', await this.authed('roles', 'GET', '/usercenter/api/v2/getGameRoles', auth, { gameId: NTE_GAME_ID }));
    const bindRole = data.bindRole;
    if (!isIntegerId(bindRole) || !Array.isArray(data.roles)) throw invalid('roles');
    const roles = data.roles.map((item) => parseRole(item));
    return { bindRoleId: Number(bindRole) === 0 ? null : String(bindRole), roles };
  }

  async roleHome(auth: NteAuth, roleId: string): Promise<JsonRecord> {
    const data = expectRecord('home', await this.authed('home', 'GET', '/apihub/awapi/yh/roleHome', auth, { roleId }));
    if (!isIntegerId(data.roleid)) throw invalid('home');
    return data;
  }

  async characters(auth: NteAuth, roleId: string): Promise<JsonRecord[]> {
    return expectRecordArray('characters', await this.authed('characters', 'GET', '/apihub/awapi/yh/characters', auth, { roleId }));
  }

  async areaProgress(auth: NteAuth, roleId: string): Promise<JsonRecord[]> {
    return expectRecordArray('areas', await this.authed('areas', 'GET', '/apihub/awapi/yh/areaProgress', auth, { roleId }));
  }

  async achievementProgress(auth: NteAuth, roleId: string): Promise<JsonRecord> {
    return expectRecord('achievements', await this.authed('achievements', 'GET', '/apihub/awapi/yh/achieveProgress', auth, { roleId }));
  }

  /** Returns the `detail` house list of the real-estate response. */
  async houses(auth: NteAuth, roleId: string): Promise<JsonRecord[]> {
    const data = expectRecord('houses', await this.authed('houses', 'GET', '/apihub/awapi/yh/realestate', auth, { roleId }));
    return expectRecordArray('houses', data.detail);
  }

  async vehicles(auth: NteAuth, roleId: string): Promise<JsonRecord> {
    return expectRecord('vehicles', await this.authed('vehicles', 'GET', '/apihub/awapi/yh/vehicles', auth, { roleId }));
  }

  /** The gacha summary takes no role parameter; the provider picks the role, reported as `roleid`. */
  async gacha(auth: NteAuth): Promise<JsonRecord> {
    const data = expectRecord('gacha', await this.authed('gacha', 'GET', '/apihub/awapi/yh/gacha', auth));
    if (!isIntegerId(data.roleid)) throw invalid('gacha');
    return data;
  }

  async gameSignState(auth: NteAuth): Promise<JsonRecord & { todaySign: boolean }> {
    const data = expectRecord('sign_state', await this.authed('sign_state', 'GET', '/apihub/awapi/signin/state', auth, { gameId: NTE_GAME_ID }));
    if (typeof data.todaySign !== 'boolean') throw invalid('sign_state');
    return data as JsonRecord & { todaySign: boolean };
  }

  async gameSignRewards(auth: NteAuth): Promise<JsonRecord[]> {
    return expectRecordArray('sign_rewards', await this.authed('sign_rewards', 'GET', '/apihub/awapi/sign/rewards', auth, { gameId: NTE_GAME_ID }));
  }

  async gameSign(auth: NteAuth, roleId: string): Promise<void> {
    await this.authed('game_sign', 'POST', '/apihub/awapi/sign', auth, undefined, { roleId, gameId: NTE_GAME_ID });
  }

  async communitySignState(auth: NteAuth): Promise<boolean> {
    const data = await this.authed('community_sign_state', 'GET', '/apihub/api/getSignState', auth, { communityId: NTE_COMMUNITY_ID });
    if (typeof data !== 'boolean') throw invalid('community_sign_state');
    return data;
  }

  async communitySign(auth: NteAuth): Promise<JsonRecord> {
    return expectRecord('community_sign', await this.authed('community_sign', 'POST', '/apihub/api/signin', auth, undefined, { communityId: NTE_COMMUNITY_ID }));
  }

  private laohuFields(deviceId: string, loginForm: boolean): Record<string, string> {
    const fields: Record<string, string> = {
      appId: LAOHU_APP_ID,
      channelId: '1',
      deviceId,
      ...LAOHU_DEVICE,
      adm: deviceId,
      idfa: '',
      sdkVersion: LAOHU_SDK_VERSION,
      bid: LAOHU_PACKAGE,
      t: String(loginForm ? this.now() : Math.floor(this.now() / 1000)),
    };
    if (loginForm) {
      fields.version = LAOHU_VERSION_CODE;
      fields.mac = '';
    } else {
      fields.versionCode = LAOHU_VERSION_CODE;
      fields.imei = '';
    }
    return fields;
  }

  private async laohu(phase: NteProviderPhase, path: string, fields: Record<string, string>): Promise<unknown> {
    const form = { ...fields, sign: laohuSign(fields) };
    const { payload, status } = await this.request(phase, 'POST', `${LAOHU_BASE_URL}${path}`, {
      headers: { 'User-Agent': LAOHU_USER_AGENT },
      form,
    });
    const record = expectRecord(phase, payload);
    if (!isProviderCode(record.code)) throw invalid(phase);
    if (String(record.code) !== '0') throw new NteProviderError(phase, { status, code: String(record.code) });
    return record.result;
  }

  private tajiduoHeaders(deviceId: string, authorization: string): Record<string, string> {
    const timestamp = String(Math.floor(this.now() / 1000));
    let nonce = '';
    for (let index = 0; index < 8; index++) nonce += DS_NONCE_ALPHABET[randomInt(DS_NONCE_ALPHABET.length)];
    const digest = createHash('md5').update(`${timestamp}${nonce}${this.options.appVersion}${TAJIDUO_DS_SALT}`).digest('hex');
    return {
      'User-Agent': TAJIDUO_USER_AGENT,
      platform: 'android',
      deviceid: deviceId,
      appversion: this.options.appVersion,
      uid: '0',
      authorization,
      ds: `${timestamp},${nonce},${digest}`,
    };
  }

  private authed(
    phase: NteProviderPhase,
    method: 'GET' | 'POST',
    path: string,
    auth: NteAuth,
    query?: Record<string, string>,
    form?: Record<string, string>,
  ): Promise<unknown> {
    return this.tajiduo(phase, method, path, { headers: this.tajiduoHeaders(auth.deviceId, auth.accessToken), query, form });
  }

  private async tajiduo(
    phase: NteProviderPhase,
    method: 'GET' | 'POST',
    path: string,
    init: { headers: Record<string, string>; query?: Record<string, string>; form?: Record<string, string> },
  ): Promise<unknown> {
    const url = new URL(path, TAJIDUO_BASE_URL);
    for (const [key, value] of Object.entries(init.query ?? {})) url.searchParams.set(key, value);
    const { payload, status } = await this.request(phase, method, url.toString(), init);
    const record = expectRecord(phase, payload);
    if (!isProviderCode(record.code)) throw invalid(phase);
    if (String(record.code) !== '0') throw new NteProviderError(phase, { status, code: String(record.code) });
    return record.data;
  }

  private async request(
    phase: NteProviderPhase,
    method: 'GET' | 'POST',
    url: string,
    init: { headers: Record<string, string>; form?: Record<string, string> },
  ): Promise<{ payload: unknown; status: number }> {
    await this.pace();
    const headers = { ...init.headers };
    let body: string | undefined;
    if (init.form) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(init.form).toString();
    }
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    try {
      let response: Response;
      try {
        response = await this.fetchImpl(url, { method, headers, body, signal: controller.signal, redirect: 'manual' });
      } catch (error) {
        throw new NteProviderError(phase, { code: timedOut ? 'timeout' : 'network', cause: error });
      }
      let text: string;
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel();
        throw new NteProviderError(phase, { status: response.status, code: 'unexpected_redirect' });
      }
      try {
        const chunks: Uint8Array[] = [];
        let size = 0;
        if (Number(response.headers.get('content-length')) > 8 * 1024 * 1024) {
          await response.body?.cancel();
          throw new NteProviderError(phase, { status: response.status, code: 'response_size' });
        }
        if (response.body) {
          const reader = response.body.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.length;
            if (size > 8 * 1024 * 1024) {
              await reader.cancel();
              throw new NteProviderError(phase, { status: response.status, code: 'response_size' });
            }
            chunks.push(value);
          }
        }
        text = Buffer.concat(chunks).toString('utf8');
      } catch (error) {
        if (error instanceof NteProviderError) throw error;
        throw new NteProviderError(phase, { status: response.status, code: timedOut ? 'timeout' : 'network', cause: error });
      }
      const payload = parseJson(text);
      if (response.status >= 400) {
        const code = isRecord(payload) && isProviderCode(payload.code) ? String(payload.code) : null;
        throw new NteProviderError(phase, { status: response.status, code });
      }
      if (payload === undefined) throw new NteProviderError(phase, { status: response.status, code: 'invalid_response' });
      return { payload, status: response.status };
    } finally {
      clearTimeout(timer);
    }
  }

  private pace(): Promise<void> {
    const turn = this.paceChain.then(async () => {
      const wait = this.lastRequestAt + this.options.requestIntervalMs - this.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      this.lastRequestAt = this.now();
    });
    this.paceChain = turn;
    return turn;
  }
}

function laohuSign(fields: Record<string, string>): string {
  const joined = Object.keys(fields).sort().map((key) => fields[key]).join('');
  return createHash('md5').update(`${joined}${LAOHU_APP_KEY}`).digest('hex');
}

function laohuEncrypt(plain: string): string {
  const cipher = createCipheriv('aes-128-ecb', Buffer.from(LAOHU_APP_KEY.slice(-16), 'utf8'), null);
  return Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]).toString('base64');
}

function parseTokens(phase: NteProviderPhase, data: JsonRecord): NteTokens {
  const { accessToken, refreshToken } = data;
  if (typeof accessToken !== 'string' || !accessToken || typeof refreshToken !== 'string' || !refreshToken) throw invalid(phase);
  return { accessToken, refreshToken };
}

function parseRole(item: unknown): NteRole {
  if (!isRecord(item)) throw invalid('roles');
  const { roleId, roleName, serverId, serverName } = item;
  if (!isPositiveIntegerId(roleId) || typeof roleName !== 'string'
    || (serverId != null && !isIntegerId(serverId)) || (serverName != null && typeof serverName !== 'string')) {
    throw invalid('roles');
  }
  // getGameRoles guarantees roleId/roleName; server metadata is only present on some responses.
  return { uid: String(roleId), nickname: roleName, serverId: serverId == null ? null : String(serverId), serverName: serverName == null ? null : serverName };
}

function parseJson(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function invalid(phase: NteProviderPhase): NteProviderError {
  return new NteProviderError(phase, { code: 'invalid_response' });
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function expectRecord(phase: NteProviderPhase, value: unknown): JsonRecord {
  if (!isRecord(value)) throw invalid(phase);
  return value;
}

function expectRecordArray(phase: NteProviderPhase, value: unknown): JsonRecord[] {
  if (!Array.isArray(value) || !value.every(isRecord)) throw invalid(phase);
  return value;
}

function isProviderCode(value: unknown): value is number | string {
  return (typeof value === 'number' && Number.isInteger(value)) || (typeof value === 'string' && /^-?\d+$/.test(value));
}

function isIntegerId(value: unknown): value is number | string {
  return (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) || (typeof value === 'string' && /^\d+$/.test(value));
}

function isPositiveIntegerId(value: unknown): value is number | string {
  return isIntegerId(value) && /[1-9]/.test(String(value));
}
