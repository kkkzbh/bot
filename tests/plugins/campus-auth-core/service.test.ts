import '../../support/koishi-runtime-fixture.js';
import { describe, expect, it, vi } from 'vitest';
import { CAMPUS_AUTH_PROVIDER_SECOND_CLASS, CAMPUS_AUTH_PROVIDER_ZYH, CampusAuthUserError } from '../../../src/plugins/campus-auth-core/types.js';
import { owner } from '../../support/campus-owner-fixture.js';
import { createAuthService, provider, bind } from './fixtures.js';

describe('campus authentication and one-time actions', () => {
  it.each([
    ['managed_credentials', CAMPUS_AUTH_PROVIDER_ZYH],
    ['session_credentials', CAMPUS_AUTH_PROVIDER_ZYH],
    ['session_import', CAMPUS_AUTH_PROVIDER_ZYH],
    ['managed_credentials', CAMPUS_AUTH_PROVIDER_SECOND_CLASS],
    ['direct_credentials', CAMPUS_AUTH_PROVIDER_SECOND_CLASS],
    ['token_import', CAMPUS_AUTH_PROVIDER_SECOND_CLASS],
  ] as const)('persists %s only after the six-digit confirmation', async (method, providerId) => {
    const { service, database } = createAuthService();
    service.registerProvider(provider(CAMPUS_AUTH_PROVIDER_ZYH, ['managed_credentials', 'session_credentials', 'session_import']));
    service.registerProvider(provider(CAMPUS_AUTH_PROVIDER_SECOND_CLASS, ['managed_credentials', 'direct_credentials', 'token_import']));
    const identity = owner(method);
    const started = await service.startBinding(identity, providerId);
    const token = new URL(started.link).searchParams.get('token')!;
    await service.submitBinding(token, method, {});
    expect(await service.getActiveSession(identity.ownerKey, providerId)).toBeNull();
    const page = await service.resolveBindPage(token);
    expect(page.confirmCode).toMatch(/^\d{6}$/);
    await service.confirmBinding(identity, providerId, page.confirmCode!);
    expect((await service.getActiveSession<{ token: string }>(identity.ownerKey, providerId))?.payload.token).toContain(method);
    const stored = JSON.stringify([...database.tables.values()]);
    expect(stored).not.toContain(`${method}-session-token`);
    expect(stored).not.toContain(page.confirmCode);
    expect(stored).not.toContain('fixture-password');
  });

  it('rejects cross-channel confirmation and expires one-time links', async () => {
    const { service, advance } = createAuthService();
    service.registerProvider(provider(CAMPUS_AUTH_PROVIDER_ZYH, ['session_import']));
    const identity = owner();
    const started = await service.startBinding(identity, CAMPUS_AUTH_PROVIDER_ZYH);
    const token = new URL(started.link).searchParams.get('token')!;
    await service.submitBinding(token, 'session_import', {});
    const code = (await service.resolveBindPage(token)).confirmCode!;
    await expect(service.confirmBinding(identity, CAMPUS_AUTH_PROVIDER_ZYH, code === '000000' ? '000001' : '000000')).rejects.toThrow('确认码不正确');
    await expect(service.confirmBinding(owner('10001', 'group:999'), CAMPUS_AUTH_PROVIDER_ZYH, code)).rejects.toThrow('原会话');
    advance(600_001);
    await expect(service.resolveBindPage(token)).rejects.toThrow('已过期');
  });

  it('serializes duplicate submissions and enforces the attempt limit', async () => {
    const { service } = createAuthService(2);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let callCount = 0;
    service.registerProvider({
      ...provider(CAMPUS_AUTH_PROVIDER_ZYH, ['session_import']),
      authenticate: async () => {
        callCount += 1;
        await gate;
        throw new CampusAuthUserError('验证失败');
      },
    });
    const started = await service.startBinding(owner(), CAMPUS_AUTH_PROVIDER_ZYH);
    const token = new URL(started.link).searchParams.get('token')!;
    const first = service.submitBinding(token, 'session_import', {});
    const duplicate = service.submitBinding(token, 'session_import', {});
    release();
    const results = await Promise.allSettled([first, duplicate]);
    expect(callCount).toBe(1);
    expect(results.every((result) => result.status === 'rejected')).toBe(true);
    await expect(service.submitBinding(token, 'session_import', {})).rejects.toThrow('验证失败');
    await expect(service.submitBinding(token, 'session_import', {})).rejects.toThrow('尝试次数已用完');
  });

  it('keeps independent 二课 sessions when 志愿汇 is unbound', async () => {
    const { service } = createAuthService();
    service.registerProvider(provider(CAMPUS_AUTH_PROVIDER_ZYH, ['session_import']));
    service.registerProvider(provider(CAMPUS_AUTH_PROVIDER_SECOND_CLASS, ['token_import']));
    const identity = owner('2');
    await bind(service, identity, CAMPUS_AUTH_PROVIDER_ZYH, 'session_import');
    await bind(service, identity, CAMPUS_AUTH_PROVIDER_SECOND_CLASS, 'token_import');
    await service.unbind(identity, CAMPUS_AUTH_PROVIDER_ZYH);
    expect(await service.getActiveSession(identity.ownerKey, CAMPUS_AUTH_PROVIDER_SECOND_CLASS)).not.toBeNull();
  });

  it('encrypts location-action payloads and commits a one-time action exactly once', async () => {
    const { service, database } = createAuthService();
    const prepare = vi.fn(async ({ payload }: { payload: unknown }) => ({
      title: '测试活动',
      actionLabel: '签到',
      details: ['距签到点 10 米'],
      payload: { activityId: 'activity-1', received: payload },
    }));
    const commit = vi.fn(async () => ({ message: '测试活动签到成功。' }));
    service.registerLocationActionProvider({
      id: CAMPUS_AUTH_PROVIDER_SECOND_CLASS,
      label: '河北大学二课',
      prepare,
      commit,
    });
    const started = await service.startLocationAction(owner(), CAMPUS_AUTH_PROVIDER_SECOND_CLASS, 'sign_in', { code: '123456' });
    const token = new URL(started.link).searchParams.get('token')!;
    const storedBefore = JSON.stringify(database.tables.get('campus_location_action_challenge'));
    expect(storedBefore).not.toContain('123456');
    expect(storedBefore).not.toContain(token);

    await service.prepareLocationAction(token, { latitude: 38.8, longitude: 115.5, accuracy: 15 });
    const ready = await service.resolveLocationActionPage(token);
    expect(ready).toMatchObject({ state: 'ready', prepared: { title: '测试活动', actionLabel: '签到' } });
    await expect(service.prepareLocationAction(token, { latitude: 38.8, longitude: 115.5, accuracy: 15 })).rejects.toThrow('状态已经变化');
    await expect(service.commitLocationAction(token, { latitude: 38.8, longitude: 115.5, accuracy: 10 })).resolves.toBe('测试活动签到成功。');
    await expect(service.commitLocationAction(token, { latitude: 38.8, longitude: 115.5, accuracy: 10 })).rejects.toThrow('已失效');
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(commit).toHaveBeenCalledTimes(1);
    const storedAfter = JSON.stringify(database.tables.get('campus_location_action_challenge'));
    expect(storedAfter).not.toContain('123456');
    expect(storedAfter).not.toContain('activity-1');
  });

  it('makes an indeterminate remote submission terminal so it cannot be replayed', async () => {
    const { service } = createAuthService();
    const commit = vi.fn(async () => { throw new TypeError('network response lost'); });
    service.registerLocationActionProvider({
      id: CAMPUS_AUTH_PROVIDER_ZYH,
      label: '志愿汇',
      prepare: async () => ({ title: '测试活动', actionLabel: '签到', details: [], payload: { activityId: '1' } }),
      commit,
    });
    const started = await service.startLocationAction(owner(), CAMPUS_AUTH_PROVIDER_ZYH, 'sign_in', { code: 'ABC123' });
    const token = new URL(started.link).searchParams.get('token')!;
    await service.prepareLocationAction(token, { latitude: 38.8, longitude: 115.5, accuracy: 15 });
    await expect(service.commitLocationAction(token, { latitude: 38.8, longitude: 115.5, accuracy: 10 })).rejects.toThrow('官方 App');
    const page = await service.resolveLocationActionPage(token);
    expect(page).toMatchObject({ state: 'completed', challenge: { status: 'uncertain' } });
    await expect(service.commitLocationAction(token, { latitude: 38.8, longitude: 115.5, accuracy: 10 })).rejects.toThrow('已失效');
    expect(commit).toHaveBeenCalledTimes(1);
  });
});
