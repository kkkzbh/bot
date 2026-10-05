import '../../support/koishi-runtime-fixture.js';
import { describe, expect, it, vi } from 'vitest';
import { CAMPUS_AUTH_PROVIDER_ZYH } from '../../../src/plugins/campus-auth-core/types.js';
import { ZyhCache } from '../../../src/plugins/zyh/cache.js';
import { ZyhService } from '../../../src/plugins/zyh/service.js';
import { ZyhSessionExpiredError } from '../../../src/plugins/zyh/types.js';
import { owner } from '../../support/campus-owner-fixture.js';
import { createDatabase } from '../../support/database-stub.js';

describe('志愿汇 session renewal', () => {
  it('refreshes only managed 志愿汇 credentials without rotating the cache version', async () => {
    const database = createDatabase();
    const expired = { authorization: 'expired', userId: 'user', platformId: '3' };
    const refreshed = { authorization: 'fresh', userId: 'user', platformId: '3' };
    const profile = { info: { nickname: '测试用户' }, hoursSystem: 1, hoursHistory: 2, hoursTotal: 3, points: 4 };
    const campusAuth = {
      getActiveSession: vi.fn(async () => ({ row: { method: 'managed_credentials', version: 7 }, payload: expired })),
      getActiveCredential: vi.fn(async () => ({ row: { id: 9 }, payload: { username: 'id-card', password: 'secret' } })),
      replaceSession: vi.fn(async () => ({ row: { method: 'managed_credentials', version: 7 }, payload: refreshed })),
      markCredentialUsed: vi.fn(async () => undefined),
      markCredentialFailure: vi.fn(async () => undefined),
      markSessionInvalid: vi.fn(async () => undefined),
      markSessionValidated: vi.fn(async () => undefined),
    };
    const client = {
      getProfile: vi.fn(async (session) => {
        if (session.authorization === 'expired') throw new ZyhSessionExpiredError();
        return profile;
      }),
      login: vi.fn(async () => refreshed),
    };
    const service = new ZyhService(campusAuth as never, client as never, new ZyhCache(database as never));
    const result = await service.ensureAuthenticated(owner());
    expect(result).toMatchObject({ session: refreshed, sessionVersion: 7 });
    expect(campusAuth.replaceSession).toHaveBeenCalledWith(owner(), CAMPUS_AUTH_PROVIDER_ZYH, 'managed_credentials', refreshed, { rotateVersion: false });
    expect(campusAuth.markCredentialUsed).toHaveBeenCalledWith(9);
  });

  it('requires rebinding when imported 志愿汇 sessions expire', async () => {
    const database = createDatabase();
    const campusAuth = {
      getActiveSession: vi.fn(async () => ({ row: { method: 'session_import', version: 2 }, payload: { authorization: 'expired', userId: 'user', platformId: '3' } })),
      markSessionInvalid: vi.fn(async () => undefined),
    };
    const client = { getProfile: vi.fn(async () => { throw new ZyhSessionExpiredError(); }) };
    const service = new ZyhService(campusAuth as never, client as never, new ZyhCache(database as never));
    await expect(service.ensureAuthenticated(owner())).rejects.toThrow('重新绑定');
    expect(campusAuth.markSessionInvalid).toHaveBeenCalled();
  });
});
