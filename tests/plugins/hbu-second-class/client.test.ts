import '../../support/koishi-runtime-fixture.js';
import { describe, expect, it, vi } from 'vitest';
import { SecondClassHttpClient } from '../../../src/plugins/hbu-second-class/client.js';
import { HbuSecondClassAuthProvider } from '../../../src/plugins/hbu-second-class/service.js';
import { SecondClassSessionExpiredError } from '../../../src/plugins/hbu-second-class/types.js';
import { owner } from '../../support/campus-owner-fixture.js';
import { fixture } from './fixtures/protocol.js';

describe('河北大学二课 protocol client', () => {
  it('offers managed renewal, one-time account, and Token binding methods', async () => {
    const directLogin = vi.fn(async () => ({
      token: 'token', schoolId: '1101092545313637006', schoolName: '河北大学', studentNo: '2026000001', accountName: '学生',
    }));
    const provider = new HbuSecondClassAuthProvider({
      getCaptcha: vi.fn(async () => ({ uuid: 'captcha-uuid', imageDataUrl: 'data:image/png;base64,fixture' })),
      directLogin,
    } as never);
    const methods = await provider.getBindingMethods();
    expect(methods.map((method) => method.id)).toEqual(['managed_credentials', 'direct_credentials', 'token_import']);
    const result = await provider.authenticate({
      identity: owner(),
      method: 'managed_credentials',
      fields: { loginName: '2026000001', password: 'secret', captchaCode: 'a1b2', captchaUuid: 'captcha-uuid', persistConsent: 'yes' },
    });
    expect(result.credentialPayload).toEqual({ loginName: '2026000001', password: 'secret' });
    expect(directLogin).toHaveBeenCalledWith({ loginName: '2026000001', password: 'secret', captchaCode: 'a1b2', captchaUuid: 'captcha-uuid' });
  });

  it('uses the Web SM2 login contract and validates the 河北大学 tenant', async () => {
    let loginBody: Record<string, unknown> = {};
    const client = new SecondClassHttpClient(async (request) => {
      const path = new URL(request.url).pathname;
      if (path === '/app/common/sm2/getKey') return { status: 200, text: fixture('second-class-sm2-key-success.json') };
      if (path === '/auth/h5/login') {
        loginBody = JSON.parse(request.body!);
        return { status: 200, text: fixture('second-class-login-success.json') };
      }
      if (path === '/app/h5/info') {
        expect(request.headers.Authorization).toBe('fixture-second-class-token');
        return { status: 200, text: fixture('second-class-info-success.json') };
      }
      if (path === '/app/h5/school/info') return { status: 200, text: fixture('second-class-school-success.json') };
      throw new Error(`unexpected path ${path}`);
    });
    const session = await client.directLogin({ loginName: '2026000001', password: 'plain-secret', captchaCode: '1234', captchaUuid: 'uuid' });
    expect(session).toMatchObject({ token: 'fixture-second-class-token', schoolId: '1101092545313637006', schoolName: '河北大学' });
    expect(loginBody).toMatchObject({ loginName: '2026000001', code: '1234', uuid: 'uuid', passwordEncrypt: true });
    expect(loginBody.password).not.toBe('plain-secret');
    expect(String(loginBody.password)).toMatch(/^[0-9a-f]+$/i);
  });

  it('rejects imported tokens from a different tenant', async () => {
    const client = new SecondClassHttpClient(async (request) => {
      if (new URL(request.url).pathname === '/app/h5/info') return { status: 200, text: fixture('second-class-info-success.json') };
      return { status: 200, text: JSON.stringify({ code: 200, data: { id: 'other-school', name: '其他大学' } }) };
    });
    await expect(client.importToken('other-token')).rejects.toThrow('不属于河北大学');
  });

  it('treats HTTP and envelope 401 responses as expired sessions', async () => {
    const httpClient = new SecondClassHttpClient(async () => ({ status: 401, text: JSON.stringify({ code: 401, msg: 'expired' }) }));
    await expect(httpClient.importToken('expired')).rejects.toBeInstanceOf(SecondClassSessionExpiredError);
  });

  it('preflights a reused sign code, loads configured locations, and calls the matching endpoint', async () => {
    const requests: Array<{ path: string; method: string; body?: string }> = [];
    const client = new SecondClassHttpClient(async (request) => {
      const path = new URL(request.url).pathname;
      requests.push({ path, method: request.method, body: request.body });
      if (path.includes('/getByCode/v2/')) {
        return { status: 200, text: JSON.stringify({ code: 200, data: {
          id: 'activity-1', activityName: '测试二课活动', activityType: 1, locationOpenStatus: 1, activitySignCode: { type: 0 },
        } }) };
      }
      if (path.includes('/editDetail/')) {
        return { status: 200, text: JSON.stringify({ code: 200, data: {
          signAddressList: [{ latitude: '38.8', longitude: '115.5', radius: '100', address: '河北大学' }],
        } }) };
      }
      return { status: 200, text: JSON.stringify({ code: 200, message: '成功', data: { signType: 0 } }) };
    });
    const info = await client.getSignCodeInfo('token', '123456');
    expect(info).toMatchObject({ activityId: 'activity-1', operation: 'sign_in', locationRequired: true });
    expect(await client.getSignLocations('token', info.activityId)).toEqual([
      { latitude: 38.8, longitude: 115.5, radius: 100, address: '河北大学' },
    ]);
    await client.submitSignCode('token', info, '123456');
    expect(requests.map((request) => request.path)).toEqual([
      '/app/h5/activity/getByCode/v2/123456',
      '/app/h5/activity/editDetail/activity-1',
      '/app/h5/tBizSignActivity/signOrSignOut',
    ]);
    expect(JSON.parse(requests[2]!.body!)).toEqual({ code: '123456' });
  });
});
