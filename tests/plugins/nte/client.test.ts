import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  return { ...actual, randomInt: vi.fn(actual.randomInt) };
});

const { randomInt } = await import('node:crypto');
const { NteClient, NteProviderError } = await import('../../../src/plugins/nte/client.js');

const NOW = Date.UTC(2026, 9, 7, 4, 0, 0);
const DEVICE_ID = 'HT0123456789ABCD';
const AUTH = { accessToken: 'access-secret', deviceId: DEVICE_ID };

type Call = { url: URL; method: string; headers: Record<string, string>; form: Record<string, string> };

function upstream(respond: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const call = {
      url: new URL(String(input)),
      method: init?.method ?? 'GET',
      headers: { ...(init?.headers as Record<string, string>) },
      form: Object.fromEntries(new URLSearchParams(typeof init?.body === 'string' ? init.body : '')),
    };
    calls.push(call);
    return respond(call);
  });
  const client = new NteClient({ appVersion: '1.2.5', requestIntervalMs: 0, fetchImpl: fetchImpl as typeof fetch, now: () => NOW });
  return { client, calls };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

afterEach(() => {
  vi.useRealTimers();
  vi.mocked(randomInt).mockRestore();
});

it('does not forward authentication through redirects and bounds response bodies', async () => {
  const redirectFetch = vi.fn(async (_input: unknown, init?: RequestInit) => {
    expect(init?.redirect).toBe('manual');
    return new Response('', { status: 307, headers: { location: 'https://other.example/' } });
  });
  const client = new NteClient({ appVersion: '1.2.7', requestIntervalMs: 0, fetchImpl: redirectFetch as typeof fetch });
  await expect(client.refresh(DEVICE_ID, 'sensitive-refresh')).rejects.toMatchObject({ status: 307, code: 'unexpected_redirect' });
  expect(redirectFetch).toHaveBeenCalledTimes(1);
  const huge = new NteClient({ appVersion: '1.2.7', requestIntervalMs: 0, fetchImpl: async () => new Response('{}', { headers: { 'content-length': '9000000' } }) });
  await expect(huge.roleHome(AUTH, '100001')).rejects.toMatchObject({ status: 200, code: 'response_size' });
});

describe('Laohu SMS login', () => {
  it('checks the code, then logs in with the signed form and AES-ECB encrypted phone and code', async () => {
    const { client, calls } = upstream((call) => json(call.url.pathname === '/openApi/sms/new/login'
      ? { code: 0, message: 'ok', result: { userId: 9001, token: 'laohu-token' } }
      : { code: 0, message: 'ok' }));

    await client.sendSms(DEVICE_ID, '13800138000');
    await expect(client.loginBySms(DEVICE_ID, '13800138000', '123456')).resolves.toEqual({ userId: '9001', token: 'laohu-token' });

    // Golden signatures computed with the reference implementation's algorithm (Python hashlib) and openssl AES-128-ECB.
    const common = {
      appId: '10550', channelId: '1', deviceId: DEVICE_ID, deviceType: 'Pixel 6', deviceModel: 'Pixel 6', deviceName: 'Pixel 6',
      deviceSys: 'Android 14', adm: DEVICE_ID, idfa: '', sdkVersion: '4.273.0', bid: 'com.pwrd.htassistant',
    };
    expect(calls.map((call) => `${call.method} ${call.url.href}`)).toEqual([
      'POST https://user.laohu.com/m/newApi/sendPhoneCaptchaWithOutLogin',
      'POST https://user.laohu.com/m/newApi/checkPhoneCaptchaWithOutLogin',
      'POST https://user.laohu.com/openApi/sms/new/login',
    ]);
    expect(calls[0].form).toEqual({
      ...common, t: '1791345600', versionCode: '12', imei: '', cellphone: '13800138000', areaCodeId: '1', type: '16',
      sign: 'fc4bba7646c5133ae79441f844d1fff6',
    });
    expect(calls[1].form).toEqual({
      ...common, t: '1791345600', versionCode: '12', imei: '', cellphone: '13800138000', captcha: '123456',
      sign: 'c430037fe43e00686225aa6fac007aa2',
    });
    expect(calls[2].form).toEqual({
      ...common, t: '1791345600000', version: '12', mac: '', cellphone: 'Rlh+swk6SKpMGqO+z6pMQw==', captcha: 'TyWSYItqCceQ7+iFvOTXbA==',
      areaCodeId: '1', type: '16', sign: 'd0742d4ac89d54f3d35dc769eb2af282',
    });
    expect(calls[2].headers).toMatchObject({ 'User-Agent': 'okhttp/4.9.0', 'Content-Type': 'application/x-www-form-urlencoded' });
  });

  it('stops before login when the SMS code check is rejected', async () => {
    const { client, calls } = upstream(() => json({ code: 10006, message: '验证码错误' }));

    await expect(client.loginBySms(DEVICE_ID, '13800138000', '000000')).rejects.toMatchObject({
      name: 'NteProviderError', phase: 'sms_check', status: 200, code: '10006', message: '校验短信验证码失败（HTTP 200，上游代码 10006）',
    });
    expect(calls).toHaveLength(1);
  });

  it.each([
    ['missing token', { userId: 9001 }],
    ['zero user id', { userId: 0, token: 'laohu-token' }],
    ['empty token', { userId: '9001', token: '' }],
  ])('rejects a login result with %s', async (_case, result) => {
    const { client } = upstream((call) => json(call.url.pathname === '/openApi/sms/new/login' ? { code: 0, result } : { code: 0 }));

    await expect(client.loginBySms(DEVICE_ID, '13800138000', '123456')).rejects.toMatchObject({ phase: 'laohu_login', code: 'invalid_response' });
  });
});

describe('Tajiduo protocol', () => {
  it('signs requests with the DS header and exchanges the Laohu token for a user-center session', async () => {
    const nonce = [0, 27, 2, 29, 4, 31, 6, 33]; // "AbCdEfGh"
    vi.mocked(randomInt).mockImplementation((() => nonce.shift()!) as typeof randomInt);
    const { client, calls } = upstream(() => json({ code: 0, msg: 'ok', data: { accessToken: 'access-1', refreshToken: 'refresh-1', uid: 5550001 } }));

    await expect(client.userCenterLogin(DEVICE_ID, { userId: '9001', token: 'laohu-token' })).resolves.toEqual({
      accessToken: 'access-1', refreshToken: 'refresh-1', centerUid: '5550001',
    });
    expect(calls[0].url.href).toBe('https://bbs-api.tajiduo.com/usercenter/api/login');
    expect(calls[0].form).toEqual({ token: 'laohu-token', userIdentity: '9001', appId: '10551' });
    expect(calls[0].headers).toEqual({
      'User-Agent': 'okhttp/4.12.0',
      platform: 'android',
      deviceid: DEVICE_ID,
      appversion: '1.2.5',
      uid: '0',
      authorization: '',
      // md5("1791345600" + "AbCdEfGh" + "1.2.5" + salt), computed with Python hashlib.
      ds: '1791345600,AbCdEfGh,bed5110010421d199795d81f943346c2',
      'Content-Type': 'application/x-www-form-urlencoded',
    });
  });

  it('refreshes with the refresh token as authorization', async () => {
    const { client, calls } = upstream(() => json({ code: 0, data: { accessToken: 'access-2', refreshToken: 'refresh-2' } }));

    await expect(client.refresh(DEVICE_ID, 'refresh-1')).resolves.toEqual({ accessToken: 'access-2', refreshToken: 'refresh-2' });
    expect(calls[0]).toMatchObject({ method: 'POST', headers: { authorization: 'refresh-1' } });
    expect(calls[0].url.pathname).toBe('/usercenter/api/refreshToken');
  });

  it('parses the current {bindRole, roles} role list', async () => {
    const { client, calls } = upstream(() => json({
      code: 0,
      data: {
        bindRole: 100002,
        roles: [
          { roleId: 100001, roleName: '甲', serverId: 1, serverName: '国服', lev: 30 },
          { roleId: '100002', roleName: '乙', serverId: '2', serverName: '国服二区' },
        ],
      },
    }));

    await expect(client.gameRoles(AUTH)).resolves.toEqual({
      bindRoleId: '100002',
      roles: [
        { uid: '100001', nickname: '甲', serverId: '1', serverName: '国服' },
        { uid: '100002', nickname: '乙', serverId: '2', serverName: '国服二区' },
      ],
    });
    expect(calls[0].url.href).toBe('https://bbs-api.tajiduo.com/usercenter/api/v2/getGameRoles?gameId=1289');
    expect(calls[0].headers.authorization).toBe('access-secret');
  });

  it('accepts verified roles when the provider omits optional server metadata', async () => {
    const { client } = upstream(() => json({ code: 0, data: { bindRole: 0, roles: [{ roleId: 100001, roleName: '甲' }] } }));
    await expect(client.gameRoles(AUTH)).resolves.toEqual({ bindRoleId: null, roles: [{ uid: '100001', nickname: '甲', serverId: null, serverName: null }] });
  });

  it.each([
    ['a bare role array', [{ roleId: 100001, roleName: '甲', serverId: 1, serverName: '国服' }]],
    ['a role with a non-string serverName', { bindRole: 0, roles: [{ roleId: 100001, roleName: '甲', serverName: 3 }] }],
    ['a role with id 0', { bindRole: 0, roles: [{ roleId: 0, roleName: '甲', serverId: 1, serverName: '国服' }] }],
    ['missing bindRole', { roles: [] }],
  ])('rejects %s', async (_case, data) => {
    const { client } = upstream(() => json({ code: 0, data }));

    await expect(client.gameRoles(AUTH)).rejects.toMatchObject({ phase: 'roles', code: 'invalid_response' });
  });

  it('returns provider records as-is so absent, null and false values stay distinguishable', async () => {
    const home = { roleid: '100001', staminaMaxValue: 240, dayvalue: 0, weekcopiesremainCnt: null, realestate: { ownCnt: 0 } };
    const vehicles = { ownCnt: 1, detail: [{ id: 'vehicle007', name: '车', own: false }] };
    const { client } = upstream((call) => json({ code: 0, data: call.url.pathname.endsWith('roleHome') ? home : vehicles }));

    const result = await client.roleHome(AUTH, '100001');
    expect(result).toEqual(home);
    expect(result).not.toHaveProperty('staminaValue');
    await expect(client.vehicles(AUTH, '100001')).resolves.toEqual(vehicles);
  });

  it('sends role and game identifiers to the sign endpoints', async () => {
    const { client, calls } = upstream((call) => json({ code: 0, data: call.url.pathname === '/apihub/api/getSignState' ? false : {} }));

    await expect(client.communitySignState(AUTH)).resolves.toBe(false);
    await client.communitySign(AUTH);
    await client.gameSign(AUTH, '100001');
    expect(calls.map((call) => [call.method, call.url.pathname + call.url.search, call.form])).toEqual([
      ['GET', '/apihub/api/getSignState?communityId=2', {}],
      ['POST', '/apihub/api/signin', { communityId: '2' }],
      ['POST', '/apihub/awapi/sign', { roleId: '100001', gameId: '1289' }],
    ]);
  });
});

describe('failure context', () => {
  const secret = 'leaked-refresh-token-value';

  it.each([
    ['an HTTP error', () => new Response(`{"code":401,"msg":"${secret}"}`, { status: 401 }), { status: 401, code: '401', message: '读取角色主页失败（HTTP 401，上游代码 401）', authFailure: true }],
    ['an HTTP error without JSON', () => new Response(`<html>${secret}</html>`, { status: 502 }), { status: 502, code: null, message: '读取角色主页失败（HTTP 502）', authFailure: false }],
    ['a provider error code', () => json({ code: 402, msg: secret }), { status: 200, code: '402', message: '读取角色主页失败（HTTP 200，上游代码 402）', authFailure: true }],
    ['a non-JSON success body', () => new Response(`ok ${secret}`), { status: 200, code: 'invalid_response', message: '读取角色主页失败（HTTP 200，响应格式异常）', authFailure: false }],
    ['a missing envelope code', () => json({ data: { roleid: '1' }, msg: secret }), { status: null, code: 'invalid_response', message: '读取角色主页失败（响应格式异常）', authFailure: false }],
    ['a home record without roleid', () => json({ code: 0, data: { rolename: secret } }), { status: null, code: 'invalid_response', message: '读取角色主页失败（响应格式异常）', authFailure: false }],
  ])('reports %s with phase, status and code but no response content', async (_case, respond, expected) => {
    const { client } = upstream(respond);

    const error = await client.roleHome(AUTH, '100001').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(NteProviderError);
    expect(error).toMatchObject({ phase: 'home', ...expected });
    expect(JSON.stringify({ ...(error as object), message: (error as Error).message, cause: String((error as Error).cause) })).not.toContain(secret);
  });

  it('keeps the sanitized network cause', async () => {
    const { client } = upstream(() => {
      throw new TypeError('fetch failed');
    });

    const error = await client.gacha(AUTH).catch((caught: unknown) => caught as InstanceType<typeof NteProviderError>);
    expect(error).toMatchObject({ phase: 'gacha', status: null, code: 'network', message: '读取抽卡统计失败（网络错误）' });
    expect(error.cause).toMatchObject({ name: 'TypeError', message: 'fetch failed' });
  });

  it('aborts a request that exceeds the timeout', async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn((_input: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    const client = new NteClient({ appVersion: '1.2.5', requestIntervalMs: 0, fetchImpl: fetchImpl as typeof fetch, now: () => NOW, timeoutMs: 5_000 });

    const pending = client.characters(AUTH, '100001').catch((caught: unknown) => caught);
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(pending).resolves.toMatchObject({ phase: 'characters', code: 'timeout', message: '读取角色详情失败（请求超时）' });
  });

  it('spaces consecutive upstream requests by the configured interval', async () => {
    vi.useFakeTimers({ now: NOW });
    const startedAt: number[] = [];
    const fetchImpl = vi.fn(async () => {
      startedAt.push(Date.now());
      return json({ code: 0, data: [] });
    });
    const client = new NteClient({ appVersion: '1.2.5', requestIntervalMs: 1_000, fetchImpl: fetchImpl as typeof fetch, now: Date.now });

    const both = Promise.all([client.characters(AUTH, '1'), client.areaProgress(AUTH, '1')]);
    await vi.advanceTimersByTimeAsync(1_000);
    await both;
    expect(startedAt).toEqual([NOW, NOW + 1_000]);
  });
});
