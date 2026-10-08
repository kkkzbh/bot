import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { Context } from 'koishi';
import type SQLiteDriver from '@koishijs/plugin-database-sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decryptEnvelopeJson, loadOrCreateKek } from '../../../src/shared/credential-crypto.js';
import { NteProviderError } from '../../../src/plugins/nte/client.js';
import { NTE_ACCESS_TOKEN_TTL_MS, NteService, NteUserError } from '../../../src/plugins/nte/service.js';
import type { NteCredentialPayload } from '../../../src/plugins/nte/models.js';
import { NteAutomation } from '../../../src/plugins/nte/automation.js';
import { createTemporaryDirectory } from '../../support/temporary-directory.js';

const require = createRequire(join(process.cwd(), 'package.json'));
const { Context: KoishiContext } = require('koishi') as { Context: new () => Context };
const driver = (require('@koishijs/plugin-database-sqlite') as { default: typeof SQLiteDriver }).default;

const START = Date.UTC(2026, 9, 7, 4, 0, 0);
const BIND_TTL_MS = 10 * 60 * 1000;
const OWNER = 'onebot:10001';
const OTHER_OWNER = 'onebot:10002';
const PHONE = '13800138000';
const SMS_CODE = '246810';
const CENTER_UID = '5550001';
const ROLES = [
  { roleId: 100001, roleName: '甲', serverId: 1, serverName: '国服' },
  { roleId: 100002, roleName: '乙', serverId: 1, serverName: '国服' },
];
const NTE_TABLES = ['nte_bind_challenge', 'nte_sms_send', 'nte_account', 'nte_binding', 'nte_sign_attempt'] as const;

type Call = { path: string; authorization: string | undefined; form: Record<string, string> };
type Reply = Response | Promise<Response>;
type Handler = (call: Call, next: () => Reply) => Reply;

const ok = (data?: unknown) => new Response(JSON.stringify(data === undefined ? { code: 0, msg: 'ok' } : { code: 0, msg: 'ok', data }));
const laohuOk = (result?: unknown) => new Response(JSON.stringify({ code: 0, message: 'ok', result }));

/** A stateful Laohu/Tajiduo double: logins and refreshes rotate tokens, business calls require the current access token. */
function createUpstream() {
  let generation = 0;
  let access = '';
  let refresh = '';
  const calls: Call[] = [];
  const overrides = new Map<string, Handler>();
  const issue = () => {
    generation += 1;
    access = `access-${generation}`;
    refresh = `refresh-${generation}`;
    return { accessToken: access, refreshToken: refresh };
  };
  const defaults: Record<string, (call: Call) => Reply> = {
    '/m/newApi/sendPhoneCaptchaWithOutLogin': () => laohuOk(),
    '/m/newApi/checkPhoneCaptchaWithOutLogin': ({ form }) => form.captcha === SMS_CODE ? laohuOk() : new Response(JSON.stringify({ code: 10006, message: '验证码错误' })),
    '/openApi/sms/new/login': () => laohuOk({ userId: 9001, token: 'laohu-session-token' }),
    '/usercenter/api/login': () => ok({ ...issue(), uid: Number(CENTER_UID) }),
    '/usercenter/api/refreshToken': ({ authorization }) => authorization === refresh ? ok(issue()) : new Response('{"code":402,"msg":"expired"}', { status: 402 }),
    '/usercenter/api/v2/getGameRoles': () => ok({ bindRole: 0, roles: ROLES }),
    '/apihub/awapi/yh/roleHome': ({ form }) => ok({ roleid: form.roleId, rolename: '乙', staminaMaxValue: 240, dayvalue: 0 }),
    '/apihub/awapi/yh/characters': () => ok([{ id: '1001', name: '娜娜莉' }]),
    '/apihub/awapi/yh/gacha': () => ok({ roleid: '100002', gachaDetails: [] }),
    '/apihub/awapi/yh/vehicles': () => ok({ ownCnt: 0, detail: [{ id: 'vehicle007', own: false }] }),
    '/apihub/awapi/signin/state': () => ok({ day: 7, days: 3, month: 10, todaySign: false }),
    '/apihub/awapi/sign/rewards': () => ok([{ icon: 'i', name: '方斯', num: 100 }]),
    '/apihub/api/getSignState': () => ok(false),
    '/apihub/api/signin': () => ok({ exp: 5, goldCoin: 10 }),
    '/apihub/awapi/sign': () => ok(),
  };
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const form = Object.fromEntries([
      ...url.searchParams,
      ...new URLSearchParams(typeof init?.body === 'string' ? init.body : ''),
    ]);
    const call = { path: url.pathname, authorization: headers.authorization, form };
    calls.push(call);
    const fallback = defaults[url.pathname];
    if (!fallback) throw new Error(`unexpected upstream path ${url.pathname}`);
    const authenticated = url.hostname === 'user.laohu.com' || url.pathname === '/usercenter/api/login' || url.pathname === '/usercenter/api/refreshToken';
    if (!authenticated && headers.authorization !== access) return new Response('{"code":401,"msg":"unauthorized"}', { status: 401 });
    const override = overrides.get(url.pathname);
    return override ? override(call, () => fallback(call)) : fallback(call);
  }) as typeof fetch;
  return {
    fetchImpl,
    calls,
    override: (path: string, handler: Handler) => overrides.set(path, handler),
    count: (path: string) => calls.filter((call) => call.path === path).length,
  };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

let ctx: Context;
let directory: string;
let now: number;
let upstream: ReturnType<typeof createUpstream>;
let service: NteService;

beforeEach(async () => {
  directory = createTemporaryDirectory('nte-accounts-');
  now = START;
  upstream = createUpstream();
  ctx = new KoishiContext();
  ctx.plugin(driver, { path: join(directory, 'nte.db') });
  await ctx.start();
  service = new NteService(ctx, {
    publicBaseUrl: 'https://bot.example.test/',
    bindPath: '/nte/bind',
    kekPath: join(directory, 'kek.key'),
    appVersion: '1.2.5',
    bindTtlMs: BIND_TTL_MS,
    requestIntervalMs: 0,
    fetchImpl: upstream.fetchImpl,
    now: () => now,
  });
});

afterEach(async () => {
  await service.dispose();
  await ctx.stop();
});

function tokenOf(url: string): string {
  return new URL(url).searchParams.get('token')!;
}

async function loggedIn(ownerKey = OWNER): Promise<string> {
  const token = tokenOf((await service.startBinding(ownerKey)).url);
  await service.sendSms(token, PHONE);
  await service.login(token, PHONE, SMS_CODE);
  return token;
}

async function bound(ownerKey = OWNER, roleId = '100002'): Promise<void> {
  const token = await loggedIn(ownerKey);
  now += 61_000;
  const { confirmCode } = await service.selectRole(token, roleId);
  await service.confirm(ownerKey, confirmCode);
}

async function nteRows(): Promise<string> {
  const rows = await Promise.all(NTE_TABLES.map((table) => ctx.database.get(table, {})));
  return JSON.stringify(rows);
}

async function challenge(token: string) {
  const { sha256Hex } = await import('../../../src/shared/credential-crypto.js');
  const [row] = await ctx.database.get('nte_bind_challenge', { tokenHash: sha256Hex(token) });
  return row;
}

function userError(reason: string) {
  return expect.objectContaining({ name: 'NteUserError', reason });
}

describe('binding', () => {
  it('links the owner after SMS login, role selection and QQ confirmation without storing secrets in plaintext', async () => {
    const started = await service.startBinding(OWNER);
    expect(started).toEqual({ url: expect.stringMatching(/^https:\/\/bot\.example\.test\/nte\/bind\?token=[\w-]{43}$/), expiresAt: START + BIND_TTL_MS });
    const token = tokenOf(started.url);
    await expect(service.bindingState(token)).resolves.toEqual({ status: 'created', expiresAt: START + BIND_TTL_MS, roles: [] });

    await service.sendSms(token, PHONE);
    const roles = [
      { uid: '100001', nickname: '甲', serverId: '1', serverName: '国服' },
      { uid: '100002', nickname: '乙', serverId: '1', serverName: '国服' },
    ];
    await expect(service.login(token, PHONE, SMS_CODE)).resolves.toEqual({ status: 'role_selecting', expiresAt: START + BIND_TTL_MS, roles });
    const pendingRows = await nteRows();
    for (const secret of [token, PHONE, SMS_CODE, 'access-1', 'refresh-1', 'laohu-session-token']) expect(pendingRows).not.toContain(secret);

    const { confirmCode } = await service.selectRole(token, '100002');
    expect(confirmCode).toMatch(/^\d{6}$/);
    await expect(service.confirm(OTHER_OWNER, confirmCode)).rejects.toEqual(userError('no_pending_confirmation'));
    await expect(service.confirm(OWNER, confirmCode)).resolves.toEqual({ ownerKey: OWNER, centerUid: CENTER_UID, role: roles[1], roles });

    expect(await challenge(token)).toMatchObject({
      status: 'confirmed', pendingCipher: null, pendingMeta: null, rolesJson: null, confirmCodeHash: null, selectedRoleId: null,
    });
    const [account] = await ctx.database.get('nte_account', {});
    const credential = decryptEnvelopeJson<NteCredentialPayload>(
      account.credentialCipher, account.credentialMeta, `nte:account-credential:v1:${CENTER_UID}`, loadOrCreateKek(join(directory, 'kek.key')),
    );
    expect(credential).toEqual({ accessToken: 'access-1', refreshToken: 'refresh-1', deviceId: expect.stringMatching(/^HT[0-9A-F]{14}$/) });
    expect(decryptEnvelopeJson(
      account.loginCredentialCipher!, account.loginCredentialMeta!, `nte:login-credential:v1:${CENTER_UID}`, loadOrCreateKek(join(directory, 'kek.key')),
    )).toEqual({ userId: '9001', token: 'laohu-session-token' });
    const storedRows = await nteRows();
    for (const secret of [token, PHONE, confirmCode, 'access-1', 'refresh-1', 'laohu-session-token']) expect(storedRows).not.toContain(secret);
    await expect(service.getAccount(OWNER)).resolves.toEqual({ ownerKey: OWNER, centerUid: CENTER_UID, role: roles[1], roles });
    await expect(service.getAccount(OTHER_OWNER)).resolves.toBeNull();

    await expect(service.confirm(OWNER, confirmCode)).rejects.toEqual(userError('no_pending_confirmation'));
    await expect(service.bindingState(token)).resolves.toMatchObject({ status: 'confirmed', roles: [] });
    await expect(service.selectRole(token, '100001')).rejects.toEqual(userError('binding_expired'));
  });

  it('voids the binding after repeated wrong confirmation codes and erases the pending login', async () => {
    const token = await loggedIn();
    const { confirmCode } = await service.selectRole(token, '100001');
    const wrong = confirmCode === '000000' ? '111111' : '000000';

    for (let attempt = 1; attempt < 5; attempt++) {
      await expect(service.confirm(OWNER, wrong)).rejects.toEqual(userError('confirm_mismatch'));
    }
    await expect(service.confirm(OWNER, wrong)).rejects.toEqual(userError('confirm_locked'));
    await expect(service.confirm(OWNER, confirmCode)).rejects.toEqual(userError('no_pending_confirmation'));
    expect(await challenge(token)).toMatchObject({ status: 'failed', confirmFailures: 5, pendingCipher: null, rolesJson: null, confirmCodeHash: null });
    expect(await ctx.database.get('nte_account', {})).toEqual([]);
    await expect(service.bindingState(token)).resolves.toMatchObject({ status: 'expired' });
  });

  it('rejects selecting a role that the login did not return', async () => {
    const token = await loggedIn();

    await expect(service.selectRole(token, '999999')).rejects.toEqual(userError('role_not_found'));
  });

  it('expires an unconfirmed login and erases its encrypted tokens', async () => {
    const token = await loggedIn();
    now = START + BIND_TTL_MS;

    await expect(service.bindingState(token)).resolves.toEqual({ status: 'expired', expiresAt: START + BIND_TTL_MS, roles: [] });
    expect(await challenge(token)).toMatchObject({ status: 'expired', pendingCipher: null, pendingMeta: null, rolesJson: null });
    await expect(service.selectRole(token, '100001')).rejects.toEqual(userError('binding_expired'));
  });

  it('erases an abandoned login during scheduled maintenance without another browser request', async () => {
    const token = await loggedIn();
    now = START + BIND_TTL_MS;
    await service.maintain();
    expect(await challenge(token)).toMatchObject({ status: 'expired', pendingCipher: null, pendingMeta: null, rolesJson: null });
  });

  it('discards a login that finishes after the owner restarted binding', async () => {
    const token = tokenOf((await service.startBinding(OWNER)).url);
    await service.sendSms(token, PHONE);
    const gate = deferred();
    upstream.override('/openApi/sms/new/login', async () => {
      await gate.promise;
      return laohuOk({ userId: 9001, token: 'laohu-session-token' });
    });

    const login = service.login(token, PHONE, SMS_CODE);
    await expect(service.login(token, PHONE, SMS_CODE)).rejects.toEqual(userError('login_in_progress'));
    await service.startBinding(OWNER);
    gate.resolve();

    await expect(login).rejects.toEqual(userError('binding_expired'));
    expect(await challenge(token)).toMatchObject({ status: 'cancelled', pendingCipher: null, loginAttemptId: null });
    expect(await nteRows()).not.toContain('access-1');
  });

  it('counts failed SMS logins and voids the binding at the limit', async () => {
    const token = tokenOf((await service.startBinding(OWNER)).url);
    await service.sendSms(token, PHONE);

    for (let attempt = 0; attempt < 5; attempt++) {
      await expect(service.login(token, PHONE, '000000')).rejects.toMatchObject({ phase: 'sms_check', code: '10006' });
    }
    expect(await challenge(token)).toMatchObject({ status: 'failed', loginFailures: 5, failurePhase: 'sms_check', failureCode: '10006' });
    await expect(service.login(token, PHONE, SMS_CODE)).rejects.toEqual(userError('binding_expired'));
  });
});

describe('SMS limits', () => {
  it('lets only one of two concurrent sends through and ties the code to the first phone', async () => {
    const token = tokenOf((await service.startBinding(OWNER)).url);

    const results = await Promise.allSettled([service.sendSms(token, PHONE), service.sendSms(token, PHONE)]);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({ reason: userError('sms_cooldown') });
    expect(upstream.count('/m/newApi/sendPhoneCaptchaWithOutLogin')).toBe(1);

    now += 61_000;
    await expect(service.sendSms(token, '13900139000')).rejects.toEqual(userError('phone_mismatch'));
    await expect(service.login(token, '13900139000', SMS_CODE)).rejects.toEqual(userError('phone_mismatch'));
    expect(upstream.count('/m/newApi/checkPhoneCaptchaWithOutLogin')).toBe(0);
  });

  it('applies the phone cooldown across bindings and caps sends per binding', async () => {
    const first = tokenOf((await service.startBinding(OWNER)).url);
    const second = tokenOf((await service.startBinding(OTHER_OWNER)).url);
    await service.sendSms(first, PHONE);

    await expect(service.sendSms(second, PHONE)).rejects.toEqual(userError('sms_cooldown'));
    for (let send = 1; send < 3; send++) {
      now += 61_000;
      await service.sendSms(first, PHONE);
    }
    now += 61_000;
    await expect(service.sendSms(first, PHONE)).rejects.toEqual(userError('sms_limit'));
    expect(upstream.count('/m/newApi/sendPhoneCaptchaWithOutLogin')).toBe(3);
  });
});

describe('shared credentials', () => {
  it('refreshes a stale credential once for concurrent owners and stores the rotated tokens', async () => {
    await bound(OWNER);
    await bound(OTHER_OWNER, '100001');
    now += NTE_ACCESS_TOKEN_TTL_MS;
    const gate = deferred();
    upstream.override('/usercenter/api/refreshToken', async (call, next) => {
      await gate.promise;
      expect(call.authorization).toBe('refresh-2');
      return next();
    });

    const queries = Promise.all([service.query(OWNER, 'home'), service.query(OTHER_OWNER, 'home'), service.query(OWNER, 'vehicles')]);
    gate.resolve();
    const [first, second] = await queries;

    expect(upstream.count('/usercenter/api/refreshToken')).toBe(1);
    expect(first.data).toMatchObject({ roleid: '100002' });
    expect(second.data).toMatchObject({ roleid: '100001' });
    const accounts = await ctx.database.get('nte_account', {});
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({ centerUid: CENTER_UID, version: 3, accessIssuedAt: now });
    expect(decryptEnvelopeJson<NteCredentialPayload>(
      accounts[0].credentialCipher, accounts[0].credentialMeta, `nte:account-credential:v1:${CENTER_UID}`, loadOrCreateKek(join(directory, 'kek.key')),
    )).toMatchObject({ accessToken: 'access-3', refreshToken: 'refresh-3' });
  });

  it('refreshes once and retries when the provider rejects a fresh access token', async () => {
    await bound();
    let rejected = false;
    upstream.override('/apihub/awapi/yh/vehicles', () => {
      if (rejected) return ok({ ownCnt: 0 });
      rejected = true;
      return new Response('{"code":401}', { status: 401 });
    });

    await expect(service.query(OWNER, 'vehicles')).resolves.toMatchObject({ data: { ownCnt: 0 } });
    expect(upstream.calls.filter((call) => call.path === '/apihub/awapi/yh/vehicles').map((call) => call.authorization)).toEqual(['access-1', 'access-2']);
  });

  it('keeps the credential until the last owner unbinds', async () => {
    await bound(OWNER);
    await bound(OTHER_OWNER);

    await service.unbind(OWNER);
    await expect(service.getAccount(OWNER)).resolves.toBeNull();
    await expect(service.query(OTHER_OWNER, 'home')).resolves.toMatchObject({ role: { uid: '100002' } });
    await service.unbind(OTHER_OWNER);

    expect(await ctx.database.get('nte_account', {})).toEqual([]);
    expect(await ctx.database.get('nte_binding', {})).toEqual([]);
    await expect(service.unbind(OTHER_OWNER)).rejects.toEqual(userError('not_bound'));
  });

  it('does not recreate a credential when the last owner unbinds during a refresh', async () => {
    await bound();
    now += NTE_ACCESS_TOKEN_TTL_MS;
    const gate = deferred();
    const refreshing = deferred();
    upstream.override('/usercenter/api/refreshToken', async () => {
      refreshing.resolve();
      await gate.promise;
      return ok({ accessToken: 'access-9', refreshToken: 'refresh-9' });
    });

    const query = service.query(OWNER, 'home');
    await refreshing.promise;
    await service.unbind(OWNER);
    gate.resolve();

    await expect(query).rejects.toEqual(userError('not_bound'));
    expect(await ctx.database.get('nte_account', {})).toEqual([]);
    expect(await ctx.database.get('nte_binding', {})).toEqual([]);
  });

  it('cancels a pending confirmation when the owner unbinds', async () => {
    await bound();
    const token = await loggedIn();
    const { confirmCode } = await service.selectRole(token, '100001');

    await service.unbind(OWNER);
    await expect(service.confirm(OWNER, confirmCode)).rejects.toEqual(userError('no_pending_confirmation'));
    expect(await ctx.database.get('nte_account', {})).toEqual([]);
    expect(await challenge(token)).toMatchObject({ status: 'cancelled', pendingCipher: null });
  });

  it('requires reauthorization when both session renewal and the saved login are rejected', async () => {
    await bound();
    now += NTE_ACCESS_TOKEN_TTL_MS;
    upstream.override('/usercenter/api/refreshToken', () => new Response('{"code":402,"msg":"expired"}', { status: 402 }));
    upstream.override('/usercenter/api/login', () => new Response('{"code":401}', { status: 401 }));

    await expect(service.query(OWNER, 'home')).rejects.toEqual(userError('reauth_required'));
    const callsAfterRejection = upstream.calls.length;
    await expect(service.sign(OWNER)).resolves.toEqual([
      expect.objectContaining({ kind: 'community', status: 'failed', message: expect.stringContaining('HTTP 401') }),
      expect.objectContaining({ kind: 'game', status: 'failed', message: expect.stringContaining('异环绑定') }),
    ]);
    expect(upstream.calls).toHaveLength(callsAfterRejection);
    expect((await ctx.database.get('nte_account', {}))[0]).toMatchObject({
      reauthRequiredAt: now, failurePhase: 'tajiduo_login', failureStatus: 401, failureCode: '401',
    });

    upstream.override('/usercenter/api/login', (_call, next) => next());
    await bound();
    await expect(service.query(OWNER, 'home')).resolves.toMatchObject({ kind: 'home' });
  });

  it('restores a session from encrypted login credentials once for concurrent queries after restart', async () => {
    await bound();
    await service.dispose();
    service = new NteService(ctx, {
      publicBaseUrl: 'https://bot.example.test', bindPath: '/nte/bind', kekPath: join(directory, 'kek.key'),
      appVersion: '1.2.7', bindTtlMs: BIND_TTL_MS, requestIntervalMs: 0, fetchImpl: upstream.fetchImpl, now: () => now,
    });
    now += NTE_ACCESS_TOKEN_TTL_MS;
    upstream.override('/usercenter/api/refreshToken', () => new Response('', { status: 402 }));
    const entered = deferred();
    const gate = deferred();
    upstream.override('/usercenter/api/login', async (call, next) => {
      expect(call.form).toEqual({ token: 'laohu-session-token', userIdentity: '9001', appId: '10551' });
      entered.resolve();
      await gate.promise;
      return next();
    });
    const first = service.query(OWNER, 'home');
    await entered.promise;
    const second = service.query(OWNER, 'vehicles');
    gate.resolve();
    await expect(Promise.all([first, second])).resolves.toMatchObject([{ kind: 'home' }, { kind: 'vehicles' }]);
    expect(upstream.count('/usercenter/api/refreshToken')).toBe(1);
    expect(upstream.count('/usercenter/api/login')).toBe(2); // Initial binding and one automatic login.
    const [account] = await ctx.database.get('nte_account', {});
    expect(account).toMatchObject({ version: 2, accessIssuedAt: now, reauthRequiredAt: null, failurePhase: null });
    expect(decryptEnvelopeJson<NteCredentialPayload>(
      account.credentialCipher, account.credentialMeta, `nte:account-credential:v1:${CENTER_UID}`, loadOrCreateKek(join(directory, 'kek.key')),
    )).toMatchObject({ accessToken: 'access-2', refreshToken: 'refresh-2' });
    await service.query(OWNER, 'home');
    expect(upstream.count('/usercenter/api/login')).toBe(2);
  });

  it.each(['refresh', 'login'] as const)('keeps authorization recoverable after a temporary %s outage', async phase => {
    await bound();
    now += NTE_ACCESS_TOKEN_TTL_MS;
    upstream.override('/usercenter/api/refreshToken', (_call, next) => phase === 'login' ? new Response('', { status: 402 }) : next());
    const path = phase === 'refresh' ? '/usercenter/api/refreshToken' : '/usercenter/api/login';
    upstream.override(path, () => new Response('{"code":503}', { status: 503 }));
    await expect(service.query(OWNER, 'home')).rejects.toMatchObject({ status: 503 });
    expect((await ctx.database.get('nte_account', {}))[0]).toMatchObject({ reauthRequiredAt: null, version: 1, failureStatus: 503 });
    if (phase === 'refresh') expect(upstream.count('/usercenter/api/login')).toBe(1);
    upstream.override(path, (_call, next) => next());
    await expect(service.query(OWNER, 'home')).resolves.toMatchObject({ kind: 'home' });
    expect((await ctx.database.get('nte_account', {}))[0]).toMatchObject({ failurePhase: null, failureStatus: null });
  });

  it('rejects an automatic login for a different account without replacing the credential or issuing business calls', async () => {
    await bound();
    now += NTE_ACCESS_TOKEN_TTL_MS;
    const [before] = await ctx.database.get('nte_account', {});
    upstream.override('/usercenter/api/refreshToken', () => new Response('', { status: 402 }));
    upstream.override('/usercenter/api/login', () => ok({ accessToken: 'wrong-access', refreshToken: 'wrong-refresh', uid: 999 }));
    await expect(service.query(OWNER, 'home')).rejects.toMatchObject({ phase: 'tajiduo_login', code: 'account_mismatch' });
    const [after] = await ctx.database.get('nte_account', {});
    expect(after.credentialCipher).toBe(before.credentialCipher);
    expect(upstream.count('/apihub/awapi/yh/roleHome')).toBe(0);
  });

  it('does not restore an account unbound while automatic login is in flight', async () => {
    await bound();
    now += NTE_ACCESS_TOKEN_TTL_MS;
    upstream.override('/usercenter/api/refreshToken', () => new Response('', { status: 402 }));
    const entered = deferred(); const gate = deferred();
    upstream.override('/usercenter/api/login', async (_call, next) => { entered.resolve(); await gate.promise; return next(); });
    const query = service.query(OWNER, 'home');
    await entered.promise;
    await service.unbind(OWNER);
    gate.resolve();
    await expect(query).rejects.toEqual(userError('not_bound'));
    expect(await ctx.database.get('nte_account', {})).toEqual([]);
  });
});

describe('roles and queries', () => {
  it('switches only to a role the account currently owns upstream', async () => {
    await bound();

    await expect(service.switchRole(OWNER, '100001')).resolves.toMatchObject({ role: { uid: '100001', nickname: '甲' } });
    await expect(service.switchRole(OWNER, '999999')).rejects.toEqual(userError('role_not_found'));
    await expect(service.getAccount(OWNER)).resolves.toMatchObject({ role: { uid: '100001' } });
    await expect(service.switchRole(OTHER_OWNER, '100001')).rejects.toEqual(userError('not_bound'));
  });

  it.each([
    ['gacha', '/apihub/awapi/yh/gacha', '读取抽卡统计失败（返回的游戏角色与当前选择不一致）'],
    ['home', '/apihub/awapi/yh/roleHome', '读取角色主页失败（返回的游戏角色与当前选择不一致）'],
  ] as const)('fails a %s response that belongs to a different UID', async (kind, path, message) => {
    await bound(OWNER, '100002');
    upstream.override(path, () => ok({ roleid: '100001', rolename: '甲' }));

    const error = await service.query(OWNER, kind).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(NteProviderError);
    expect(error).toMatchObject({ phase: kind, status: null, code: 'role_mismatch', message });
    expect((await ctx.database.get('nte_account', {}))[0]).toMatchObject({ failurePhase: kind, failureCode: 'role_mismatch' });
  });

  it('returns provider records for the selected role with absent and false values intact', async () => {
    await bound();

    const home = await service.query(OWNER, 'home');
    expect(home).toEqual({
      kind: 'home',
      role: { uid: '100002', nickname: '乙', serverId: '1', serverName: '国服' },
      fetchedAt: now,
      data: { roleid: '100002', rolename: '乙', staminaMaxValue: 240, dayvalue: 0 },
    });
    expect(home.data).not.toHaveProperty('staminaValue');
    await expect(service.query(OWNER, 'vehicles')).resolves.toMatchObject({ data: { ownCnt: 0, detail: [{ id: 'vehicle007', own: false }] } });
    await expect(service.query(OWNER, 'sign-calendar')).resolves.toMatchObject({
      data: { state: { day: 7, days: 3, month: 10, todaySign: false }, rewards: [{ icon: 'i', name: '方斯', num: 100 }] },
    });
    expect(upstream.calls.find((call) => call.path === '/apihub/awapi/yh/roleHome')?.form).toEqual({ roleId: '100002' });
  });
});

describe('sign', () => {
  it('signs both services after automatically restoring a revoked session', async () => {
    await bound();
    now += NTE_ACCESS_TOKEN_TTL_MS;
    upstream.override('/usercenter/api/refreshToken', () => new Response('', { status: 402 }));
    await expect(service.sign(OWNER)).resolves.toMatchObject([{ kind: 'community', status: 'ok' }, { kind: 'game', status: 'ok' }]);
    expect(upstream.calls.find(call => call.path === '/apihub/awapi/sign')?.authorization).toBe('access-2');
    expect(upstream.count('/usercenter/api/login')).toBe(2);
    expect(await ctx.database.get('nte_sign_attempt', {})).toMatchObject([{ status: 'ok' }, { status: 'ok' }]);
  });

  it('records and delivers a daily failure when renewal fails and no saved login is available', async () => {
    await bound();
    await ctx.database.set('nte_account', { centerUid: CENTER_UID }, { loginCredentialCipher: null, loginCredentialMeta: null });
    upstream.override('/usercenter/api/refreshToken', () => new Response('', { status: 402 }));
    const messages: string[] = [];
    const jobs = new NteAutomation(ctx, service, { announcements: async () => [], codes: async () => [] }, {
      now: () => now, pollIntervalMs: 60_000, autoSignCron: '10 9 * * *', timezone: 'Asia/Shanghai',
      available: () => true, deliver: async (_destination, text) => { messages.push(text); },
    });
    try {
      await jobs.set({ ownerKey: OWNER, platform: 'onebot', selfId: 'bot', userId: '10001', channelId: '10001', guildId: '', isDirect: true }, 'auto_sign', true);
      now = Date.UTC(2026, 9, 8, 1, 10);
      await jobs.tick();
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain('HTTP 402');
      expect(messages[0]).toContain('异环绑定');
      expect(await ctx.database.get('nte_sign_attempt', {})).toMatchObject([
        { kind: 'community', status: 'failed', phase: 'refresh', httpStatus: 402 },
        { kind: 'game', status: 'failed', phase: 'refresh', httpStatus: 402 },
      ]);
      expect((await ctx.database.get('nte_subscription', {}))[0].lastError).toContain('HTTP 402');
      await jobs.tick();
      expect(messages).toHaveLength(1);
      expect(upstream.count('/usercenter/api/login')).toBe(1);
    } finally { await jobs.stop(); }
  });

  it('reports community and game sign outcomes independently and keeps attempt diagnostics', async () => {
    await bound();
    upstream.override('/apihub/api/getSignState', () => ok(true));
    upstream.override('/apihub/awapi/sign', () => new Response('{"code":500,"msg":"busy"}', { status: 500 }));

    await expect(service.sign(OWNER)).resolves.toEqual([
      { kind: 'community', status: 'already_done', message: '社区今日已签到' },
      { kind: 'game', status: 'failed', message: '游戏签到失败（HTTP 500，上游代码 500）' },
    ]);
    expect(upstream.count('/apihub/api/signin')).toBe(0);
    expect(upstream.calls.find((call) => call.path === '/apihub/awapi/sign')?.form).toEqual({ roleId: '100002', gameId: '1289' });
    expect(await ctx.database.get('nte_sign_attempt', {})).toEqual([
      expect.objectContaining({ ownerKey: OWNER, centerUid: CENTER_UID, roleId: '100002', kind: 'community', signDate: '2026-10-07', status: 'already_done', phase: null }),
      expect.objectContaining({ kind: 'game', status: 'failed', phase: 'game_sign', httpStatus: 500, providerCode: '500' }),
    ]);
  });

  it('signs both when neither is done and reports the community reward', async () => {
    await bound();
    upstream.override('/apihub/awapi/signin/state', () => ok({ day: 7, days: 3, month: 10, todaySign: true }));

    await expect(service.sign(OWNER)).resolves.toEqual([
      { kind: 'community', status: 'ok', message: '社区签到成功，获得 5 经验、10 金币' },
      { kind: 'game', status: 'already_done', message: '游戏今日已签到' },
    ]);
    expect(upstream.count('/apihub/awapi/sign')).toBe(0);
  });
});

describe('lifecycle', () => {
  it('drains in-flight work on dispose and rejects new work', async () => {
    await bound();
    const gate = deferred();
    upstream.override('/apihub/awapi/yh/characters', async (_call, next) => {
      await gate.promise;
      return next();
    });

    const query = service.query(OWNER, 'characters');
    let disposed = false;
    const disposing = service.dispose().then(() => {
      disposed = true;
    });
    await expect(service.getAccount(OWNER)).rejects.toEqual(userError('disposed'));
    await new Promise((resolve) => setImmediate(resolve));
    expect(disposed).toBe(false);
    gate.resolve();
    await disposing;
    await expect(query).resolves.toMatchObject({ data: [{ id: '1001', name: '娜娜莉' }] });
  });

  it('rejects owner keys that are not platform:userId', async () => {
    await expect(service.startBinding('10001')).rejects.toBeInstanceOf(NteUserError);
  });
});
