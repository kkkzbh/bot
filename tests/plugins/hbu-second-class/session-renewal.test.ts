import '../../support/koishi-runtime-fixture.js';
import { describe, expect, it, vi } from 'vitest';
import { CAMPUS_AUTH_PROVIDER_SECOND_CLASS } from '../../../src/plugins/campus-auth-core/types.js';
import { SecondClassCache } from '../../../src/plugins/hbu-second-class/cache.js';
import { SecondClassReauthStore } from '../../../src/plugins/hbu-second-class/reauth-store.js';
import { HbuSecondClassService, SecondClassReauthRequiredError } from '../../../src/plugins/hbu-second-class/service.js';
import { SecondClassApiError, SecondClassSessionExpiredError } from '../../../src/plugins/hbu-second-class/types.js';
import { owner } from '../../support/campus-owner-fixture.js';
import { createDatabase } from '../../support/database-stub.js';

describe('二课 session renewal', () => {
  it('requires rebinding when a 二课 session expires', async () => {
    const database = createDatabase();
    const oldSession = { token: 'expired', schoolId: '1101092545313637006', schoolName: '河北大学', studentNo: '2026000001', accountName: '学生' };
    const campusAuth = {
      getActiveSession: vi.fn(async () => ({ row: { method: 'direct_credentials', version: 4 }, payload: oldSession })),
      markSessionValidated: vi.fn(async () => undefined),
      markSessionInvalid: vi.fn(async () => undefined),
    };
    const client = {
      getUserInfo: vi.fn(async () => { throw new SecondClassSessionExpiredError(); }),
    };
    const service = new HbuSecondClassService(
      campusAuth as never,
      client as never,
      new SecondClassCache(database as never),
      new SecondClassReauthStore(database as never),
    );
    await expect(service.ensureAuthenticated(owner())).rejects.toThrow('重新绑定');
    expect(campusAuth.markSessionInvalid).toHaveBeenCalledWith(owner().ownerKey, CAMPUS_AUTH_PROVIDER_SECOND_CLASS, 'session_expired');

    campusAuth.getActiveSession.mockResolvedValueOnce({ row: { method: 'token_import', version: 5 }, payload: oldSession });
    await expect(service.ensureAuthenticated(owner())).rejects.toThrow('重新绑定');
    expect(campusAuth.markSessionInvalid).toHaveBeenCalled();
  });

  it('issues a chat captcha and renews a managed 二课 session without rotating its cache version', async () => {
    const database = createDatabase();
    const oldSession = { token: 'expired', schoolId: '1101092545313637006', schoolName: '河北大学', studentNo: '2026000001', accountName: '学生' };
    const freshSession = { ...oldSession, token: 'fresh' };
    const credential = { row: { id: 12, method: 'managed_credentials' }, payload: { loginName: '2026000001', password: 'secret' } };
    const campusAuth = {
      getActiveSession: vi.fn(async () => ({ row: { method: 'managed_credentials', version: 8 }, payload: oldSession })),
      getActiveCredential: vi.fn(async () => credential),
      replaceSession: vi.fn(async () => ({ row: { method: 'managed_credentials', version: 8 }, payload: freshSession })),
      markSessionValidated: vi.fn(async () => undefined),
      markSessionInvalid: vi.fn(async () => undefined),
      markCredentialUsed: vi.fn(async () => undefined),
      markCredentialFailure: vi.fn(async () => undefined),
    };
    const client = {
      getUserInfo: vi.fn(async () => { throw new SecondClassSessionExpiredError(); }),
      getCaptcha: vi.fn(async () => ({ uuid: 'captcha-uuid', imageDataUrl: 'data:image/png;base64,Y2FwdGNoYQ==' })),
      directLogin: vi.fn(async () => freshSession),
    };
    const store = new SecondClassReauthStore(database as never, () => 10_000);
    const service = new HbuSecondClassService(campusAuth as never, client as never, new SecondClassCache(database as never), store);

    let required: unknown;
    try {
      await service.ensureAuthenticated(owner());
    } catch (error) {
      required = error;
    }
    expect(required).toBeInstanceOf(SecondClassReauthRequiredError);
    expect((required as SecondClassReauthRequiredError).prompt.captcha.uuid).toBe('captcha-uuid');
    expect(database.tables.get('hbu_second_class_reauth')).toEqual([
      expect.objectContaining({ ownerKey: owner().ownerKey, credentialId: 12, captchaUuid: 'captcha-uuid', status: 'waiting' }),
    ]);
    expect(JSON.stringify(database.tables.get('hbu_second_class_reauth'))).not.toContain('secret');

    const renewed = await service.completeReauth(owner(), 'a1B2');
    expect(renewed).toEqual({ session: freshSession, sessionVersion: 8 });
    expect(client.directLogin).toHaveBeenCalledWith({ loginName: '2026000001', password: 'secret', captchaCode: 'a1B2', captchaUuid: 'captcha-uuid' });
    expect(campusAuth.replaceSession).toHaveBeenCalledWith(owner(), CAMPUS_AUTH_PROVIDER_SECOND_CLASS, 'managed_credentials', freshSession, { sourceCredentialId: 12, rotateVersion: false });
    expect(campusAuth.markCredentialUsed).toHaveBeenCalledWith(12);
    expect(database.tables.get('hbu_second_class_reauth')).toEqual([]);
  });

  it('accepts a 二课 captcha only in the originating chat and before expiry', async () => {
    const database = createDatabase();
    let now = 20_000;
    const store = new SecondClassReauthStore(database as never, () => now);
    await store.replace(owner(), 3, 'uuid');
    expect(await store.claim(owner('10001', 'private:other'))).toBeNull();
    expect(await store.getWaiting(owner().ownerKey)).toEqual(expect.objectContaining({ status: 'waiting', captchaUuid: 'uuid' }));
    now += 5 * 60_000;
    expect(await store.getWaiting(owner().ownerKey)).toBeNull();
    expect(database.tables.get('hbu_second_class_reauth')).toEqual([]);
  });

  it('replaces a rejected 二课 captcha while retaining the managed credential reference', async () => {
    const database = createDatabase();
    const credential = { row: { id: 5, method: 'managed_credentials' }, payload: { loginName: '2026000001', password: 'secret' } };
    const campusAuth = {
      getActiveCredential: vi.fn(async () => credential),
      markCredentialFailure: vi.fn(async () => undefined),
    };
    const client = {
      getCaptcha: vi
        .fn()
        .mockResolvedValueOnce({ uuid: 'first-uuid', imageDataUrl: 'data:image/png;base64,Zmlyc3Q=' })
        .mockResolvedValueOnce({ uuid: 'second-uuid', imageDataUrl: 'data:image/png;base64,c2Vjb25k' }),
      directLogin: vi.fn(async () => { throw new SecondClassApiError('验证码错误。', 400, 200); }),
    };
    const store = new SecondClassReauthStore(database as never, () => 30_000);
    const service = new HbuSecondClassService(campusAuth as never, client as never, new SecondClassCache(database as never), store);
    await service.beginReauth(owner());

    let required: unknown;
    try {
      await service.completeReauth(owner(), 'wrong');
    } catch (error) {
      required = error;
    }
    expect(required).toBeInstanceOf(SecondClassReauthRequiredError);
    expect((required as SecondClassReauthRequiredError).prompt.captcha.uuid).toBe('second-uuid');
    expect(await store.getWaiting(owner().ownerKey)).toEqual(expect.objectContaining({ credentialId: 5, captchaUuid: 'second-uuid' }));
  });
});
