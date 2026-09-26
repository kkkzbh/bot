import './genshin-fixture.js';
import { describe, expect, it, vi } from 'vitest';
import {
  createMemoryGenshinDeviceProfileStore
} from '../src/plugins/genshin/device-profile.js';
import {
  GenshinTakumiClient
} from '../src/plugins/genshin/takumi-client.js';
import { dailyNote, jsonResponse, role } from './genshin-fixture.js';

describe('genshin takumi client', () => {
  it('completes the game-record cookie fields from a QR root token', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = vi.fn(async (url: URL, init: RequestInit) => {
      calls.push({ url: url.toString(), init });
      if (url.pathname === '/account/auth/api/getCookieAccountInfoBySToken') {
        return jsonResponse({ retcode: 0, message: 'OK', data: { uid: '123456', cookie_token: 'cookie-token' } });
      }
      if (url.pathname === '/account/auth/api/getLTokenBySToken') {
        return jsonResponse({ retcode: 0, message: 'OK', data: { ltoken: 'ltoken-value' } });
      }
      throw new Error(`unexpected URL: ${url}`);
    });
    const client = new GenshinTakumiClient({ fetchImpl: fetchImpl as unknown as typeof fetch });

    await expect(client.completeAccountTokens({
      stoken: 'stoken-value',
      mid: 'mid-value',
      stuid: '123456',
    })).resolves.toMatchObject({
      account_id: '123456',
      cookie_token: 'cookie-token',
      ltoken: 'ltoken-value',
      ltuid: '123456',
    });

    expect(calls.map((call) => new URL(call.url).pathname)).toEqual([
      '/account/auth/api/getCookieAccountInfoBySToken',
      '/account/auth/api/getLTokenBySToken',
    ]);
    expect(calls[1].init.headers).toMatchObject({
      cookie: 'mid=mid-value; stoken=stoken-value; stuid=123456',
    });
  });

  it('sends QR login, CN role, sign-in, and gacha requests with the expected shape', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = vi.fn(async (url: URL, init: RequestInit) => {
      calls.push({ url: url.toString(), init });
      if (url.pathname === '/account/ma-cn-passport/app/createQRLogin') {
        return jsonResponse({
          retcode: 0,
          message: 'OK',
          data: {
            url: 'https://user.mihoyo.com/login-platform/mobile.html?expire=1783513587&tk=ticket-secret&token_types=1#/login/qr',
            ticket: 'ticket-secret',
          },
        });
      }
      if (url.pathname === '/account/ma-cn-passport/app/queryQRLoginStatus') {
        return jsonResponse({
          retcode: 0,
          message: 'OK',
          data: {
            status: 'Confirmed',
            tokens: [{ token_type: 1, token: 'v2_secret' }],
            user_info: { aid: '123456', mid: 'mid_secret' },
          },
        });
      }
      if (url.pathname === '/account/auth/api/getCookieAccountInfoBySToken') {
        return jsonResponse({ retcode: 0, message: 'OK', data: { uid: '123456', cookie_token: 'cookie_token_secret' } });
      }
      if (url.pathname === '/binding/api/getUserGameRolesByCookieToken') {
        return jsonResponse({ retcode: 0, message: 'OK', data: { list: [{ game_biz: 'hk4e_cn', game_uid: '100000001', region: 'cn_gf01', region_name: '天空岛', nickname: '旅行者', level: 60 }] } });
      }
      if (url.pathname === '/event/luna/info') {
        return jsonResponse({ retcode: 0, message: 'OK', data: { is_sign: false, total_sign_day: 8 } });
      }
      if (url.hostname === 'public-data-api.mihoyo.com') {
        return jsonResponse({ retcode: 0, message: 'OK', data: { code: 200, device_fp: '1234567890123' } });
      }
      if (url.pathname === '/event/luna/sign') {
        return jsonResponse({ retcode: 0, message: 'OK', data: {} });
      }
      if (url.pathname === '/binding/api/genAuthKey') {
        return jsonResponse({ retcode: 0, message: 'OK', data: { sign_type: 2, authkey_ver: 1, authkey: 'authkey-secret' } });
      }
      if (url.pathname === '/gacha_info/api/getGachaLog') {
        return jsonResponse({
          retcode: 0,
          message: 'OK',
          data: {
            list: [{
              gacha_type: '301',
              count: '1',
              time: '2026-07-08 19:30:00',
              name: '神里绫华',
              item_type: '角色',
              rank_type: '5',
              id: '1000000000000000001',
            }],
          },
        });
      }
      throw new Error(`unexpected URL: ${url}`);
    });
    const client = new GenshinTakumiClient({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      deviceId: '00000000-0000-4000-8000-000000000001',
    });
    const qr = await client.createQrLogin();
    const qrResult = await client.queryQrLogin(qr.ticket);
    if (qrResult.status !== 'Confirmed' || !qrResult.cookies) {
      throw new Error('expected confirmed qr result');
    }
    const cookies = await client.exchangeCookieToken(qrResult.cookies);
    const [selectedRole] = await client.listRoles(cookies);

    await client.signIn(cookies, selectedRole);
    const gachaAuthKey = await client.createGachaAuthKey(cookies, selectedRole);
    await client.fetchGachaLogPage(cookies, selectedRole, gachaAuthKey, '301', '0');

    expect(calls.map((call) => new URL(call.url).pathname)).toEqual([
      '/account/ma-cn-passport/app/createQRLogin',
      '/account/ma-cn-passport/app/queryQRLoginStatus',
      '/account/auth/api/getCookieAccountInfoBySToken',
      '/binding/api/getUserGameRolesByCookieToken',
      '/event/luna/info',
      '/device-fp/api/getFp',
      '/event/luna/sign',
      '/binding/api/genAuthKey',
      '/gacha_info/api/getGachaLog',
    ]);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({});
    expect(JSON.parse(String(calls[1].init.body))).toEqual({ ticket: 'ticket-secret' });
    expect(calls[0].init.headers).toMatchObject({
      'x-rpc-app_id': 'ddxf5dufpuyo',
      'x-rpc-client_type': '3',
      'x-rpc-device_id': '00000000-0000-4000-8000-000000000001',
      'content-type': 'application/json',
    });
    expect(calls[1].init.headers).toMatchObject({
      'x-rpc-app_id': 'ddxf5dufpuyo',
      'x-rpc-client_type': '3',
      'x-rpc-device_id': '00000000-0000-4000-8000-000000000001',
      'content-type': 'application/json',
    });
    expect(cookies).toMatchObject({ stoken: 'v2_secret', mid: 'mid_secret', stuid: '123456', cookie_token: 'cookie_token_secret' });
    expect(new URL(calls[2].url).hostname).toBe('passport-api.mihoyo.com');
    expect(new URL(calls[2].url).searchParams.get('stoken')).toBe('v2_secret');
    expect(new URL(calls[2].url).searchParams.get('uid')).toBe('123456');
    expect(calls[2].init.headers).toMatchObject({
      cookie: expect.stringContaining('stoken=v2_secret'),
    });
    expect(String((calls[2].init.headers as Record<string, string>).cookie)).toContain('mid=mid_secret');
    expect(String((calls[2].init.headers as Record<string, string>).cookie)).toContain('stuid=123456');
    expect(new URL(calls[3].url).hostname).toBe('passport-api.mihoyo.com');
    expect(calls[3].url).toContain('game_biz=hk4e_cn');
    expect(calls[3].init.headers).toMatchObject({
      cookie: 'account_id=123456; cookie_token=cookie_token_secret',
    });
    expect(calls[6].init.method).toBe('POST');
    expect(calls[6].init.headers).toMatchObject({
      cookie: expect.stringContaining('stoken=v2_secret'),
      'x-rpc-signgame': 'hk4e',
      ds: expect.stringMatching(/^\d+,[A-Za-z0-9]{6},[a-f0-9]{32}$/),
    });
    expect(JSON.parse(String(calls[7].init.body))).toMatchObject({ auth_appid: 'webview_gacha' });
    const gachaUrl = new URL(calls[8].url);
    expect(gachaUrl.hostname).toBe('public-operation-hk4e.mihoyo.com');
    expect(gachaUrl.pathname).toBe('/gacha_info/api/getGachaLog');
    expect(gachaUrl.searchParams.get('authkey_ver')).toBe('1');
    expect(gachaUrl.searchParams.get('sign_type')).toBe('2');
    expect(gachaUrl.searchParams.get('auth_appid')).toBe('webview_gacha');
    expect(gachaUrl.searchParams.get('gacha_type')).toBe('301');
    expect(gachaUrl.searchParams.get('size')).toBe('20');
    expect(gachaUrl.searchParams.get('end_id')).toBe('0');
  });

  it('requests and normalizes the Genshin daily note contract', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = vi.fn(async (url: URL, init: RequestInit) => {
      calls.push({ url: url.toString(), init });
      return jsonResponse({
        retcode: 0,
        message: 'OK',
        data: {
          current_resin: 172,
          max_resin: 200,
          resin_recovery_time: '13440',
          finished_task_num: 4,
          total_task_num: 4,
          is_extra_task_reward_received: true,
          remain_resin_discount_num: 2,
          resin_discount_num_limit: 3,
          current_expedition_num: 5,
          max_expedition_num: 5,
          expeditions: [{
            avatar_side_icon: 'https://upload-bbs.mihoyo.com/ayaka.png',
            status: 'Ongoing',
            remained_time: '3780',
          }],
          current_home_coin: 2_180,
          max_home_coin: 2_400,
          home_coin_recovery_time: '6600',
          transformer: {
            obtained: true,
            recovery_time: { Day: 1, Hour: 3, Minute: 20, Second: 0, reached: false },
          },
        },
      });
    });
    const deviceProfileStore = createMemoryGenshinDeviceProfileStore('00000000-0000-4000-8000-000000000001');
    deviceProfileStore.saveDeviceFp('device-fp-123');
    const client = new GenshinTakumiClient({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      deviceProfileStore,
      now: () => 1_700_000_000_000,
      recordNonce: () => 123_456,
    });

    await expect(client.fetchDailyNote({
      account_id: '123456',
      cookie_token: 'cookie-token-secret',
      ltoken: 'ltoken-secret',
      ltuid: '123456',
      stoken: 'must-not-leak-to-record-api',
    }, role())).resolves.toEqual(dailyNote({
      expeditions: [{
        avatarSideIcon: 'https://upload-bbs.mihoyo.com/ayaka.png',
        status: 'Ongoing',
        remainedSeconds: 3_780,
      }],
    }));

    expect(new URL(calls[0].url).pathname).toBe('/game_record/app/genshin/api/index');
    const requestUrl = new URL(calls[1].url);
    expect(requestUrl.hostname).toBe('api-takumi-record.mihoyo.com');
    expect(requestUrl.pathname).toBe('/game_record/app/genshin/api/dailyNote');
    expect(requestUrl.search).toBe('?role_id=100000001&server=cn_gf01');
    expect(calls[1].init.headers).toMatchObject({
      cookie: 'account_id=123456; cookie_token=cookie-token-secret; ltoken=ltoken-secret; ltuid=123456',
      referer: 'https://webstatic.mihoyo.com',
      'x-rpc-app_version': '2.95.1',
      'x-rpc-client_type': '5',
      'x-rpc-device_id': '00000000-0000-4000-8000-000000000001',
      'x-rpc-device_fp': 'device-fp-123',
      'x-rpc-tool_verison': 'v5.0.1-ys',
      ds: '1700000000,123456,0cea3ef09388c60574ce981a0a397a3d',
    });
    expect(calls[1].init.headers).not.toHaveProperty('origin');
    expect(String((calls[1].init.headers as Record<string, string>).cookie)).not.toContain('stoken');
  });

  it('turns record-api risk control into a Geetest challenge', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = vi.fn(async (url: URL, init: RequestInit) => {
      calls.push({ url: url.toString(), init });
      if (url.pathname === '/game_record/app/genshin/api/index') {
        return jsonResponse({ retcode: 1034, message: '', data: null });
      }
      if (url.pathname === '/game_record/app/card/wapi/createVerification') {
        return jsonResponse({ retcode: 0, message: 'OK', data: { gt: 'geetest-id', challenge: 'geetest-challenge' } });
      }
      throw new Error(`unexpected URL: ${url}`);
    });
    const deviceProfileStore = createMemoryGenshinDeviceProfileStore('device-id');
    deviceProfileStore.saveDeviceFp('device-fp');
    const client = new GenshinTakumiClient({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      deviceProfileStore,
      now: () => 1_700_000_000_000,
      recordNonce: () => 123_456,
    });
    const cookies = {
      account_id: '123456',
      cookie_token: 'cookie-token',
      ltoken: 'ltoken-value',
      ltuid: '123456',
    };

    await expect(client.fetchDailyNote(cookies, role())).rejects.toMatchObject({
      name: 'GenshinDailyNoteVerificationRequiredError',
      retcode: 1034,
      verification: {
        gt: 'geetest-id',
        challenge: 'geetest-challenge',
        path: '/game_record/app/genshin/api/index',
      },
    });
    expect(new URL(calls[1].url).search).toBe('?is_high=true');
    expect(calls[1].init.headers).toMatchObject({
      'x-rpc-challenge_game': '2',
      'x-rpc-challenge_path': '/game_record/app/genshin/api/index',
      'x-rpc-device_fp': 'device-fp',
    });
  });

  it('submits Geetest validation and returns the x-rpc challenge', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = vi.fn(async (url: URL, init: RequestInit) => {
      calls.push({ url: url.toString(), init });
      return jsonResponse({ retcode: 0, message: 'OK', data: { challenge: 'xrpc-challenge' } });
    });
    const deviceProfileStore = createMemoryGenshinDeviceProfileStore('device-id');
    deviceProfileStore.saveDeviceFp('device-fp');
    const client = new GenshinTakumiClient({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      deviceProfileStore,
      now: () => 1_700_000_000_000,
      recordNonce: () => 123_456,
    });

    await expect(client.verifyDailyNoteChallenge({
      account_id: '123456',
      cookie_token: 'cookie-token',
      ltoken: 'ltoken-value',
      ltuid: '123456',
    }, {
      gt: 'geetest-id',
      challenge: 'geetest-challenge',
      path: '/game_record/app/genshin/api/index',
    }, 'geetest-validate')).resolves.toBe('xrpc-challenge');

    expect(new URL(calls[0].url).pathname).toBe('/game_record/app/card/wapi/verifyVerification');
    expect(calls[0].init.headers).toMatchObject({
      'content-type': 'application/json',
      'x-rpc-challenge_game': '2',
      'x-rpc-challenge_path': '/game_record/app/genshin/api/index',
      ds: expect.stringMatching(/^1700000000,123456,[a-f0-9]{32}$/),
    });
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      geetest_challenge: 'geetest-challenge',
      geetest_validate: 'geetest-validate',
      geetest_seccode: 'geetest-validate|jordan',
    });
  });

  it('maps expired passport qr tickets to an expired status', async () => {
    const fetchImpl = vi.fn(async (url: URL) => {
      if (url.pathname === '/account/ma-cn-passport/app/queryQRLoginStatus') {
        return jsonResponse({ retcode: -106, message: 'ExpiredCode', data: null });
      }
      throw new Error(`unexpected URL: ${url}`);
    });
    const client = new GenshinTakumiClient({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      deviceId: '00000000-0000-4000-8000-000000000001',
    });

    await expect(client.queryQrLogin('expired-ticket')).resolves.toEqual({ status: 'Expired' });
  });

  it('rejects confirmed passport qr responses without root tokens', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({
      retcode: 0,
      message: 'OK',
      data: { status: 'Confirmed', tokens: [], user_info: { aid: '123456', mid: 'mid_secret' } },
    }));
    const client = new GenshinTakumiClient({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      deviceId: '00000000-0000-4000-8000-000000000001',
    });

    await expect(client.queryQrLogin('ticket-secret')).rejects.toMatchObject({
      diagnostic: 'passport qrcode confirmed without stoken, mid, or aid',
    });
  });
});
