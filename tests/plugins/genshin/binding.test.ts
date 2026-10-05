import './fixtures.js';
import { describe, expect, it, vi } from 'vitest';
import { credentialAad, decryptGenshinCredential } from '../../../src/plugins/genshin/credential.js';
import {
  GenshinDailyNoteVerificationRequiredError,
  GenshinTakumiError
} from '../../../src/plugins/genshin/takumi-client.js';
import type {
  GenshinCookieFields,
  GenshinCredentialPayload,
  GenshinCredential
} from '../../../src/plugins/genshin/types.js';
import {
  encryptEnvelopeJson
} from '../../../src/plugins/shared/credential-crypto.js';
import { completeQrBinding, createService, dailyNote, extractToken, identity, role, seedCredential } from './fixtures.js';

describe('genshin binding service', () => {
  it('keeps qr-derived stoken cookies encrypted while waiting for a multi-role selection', async () => {
    const roles = [role({ uid: '100000001' }), role({ uid: '100000002', region: 'cn_qd01', regionName: '世界树' })];
    const { service, database, client } = createService({ roles });
    const started = await service.startBinding(identity());
    const token = extractToken(started.link);

    const page = await service.resolveBindPageChallenge(token);
    expect(page).toMatchObject({ state: 'qr', qrUrl: 'https://user.mihoyo.com/login-platform/mobile.html?tk=ticket-secret#/login/qr' });

    const first = await service.pollQrLogin(token);

    expect(first).toMatchObject({ kind: 'role_selection', roles });
    const [challenge] = database.tables.get('genshin_bind_challenge') ?? [];
    expect(challenge).toMatchObject({ status: 'role_selecting', pendingRolesJson: JSON.stringify(roles) });
    expect(JSON.stringify(challenge)).not.toContain('v2_secret');
    expect(JSON.stringify(challenge)).not.toContain('cookie_token_secret');
    expect(client.completeAccountTokens).toHaveBeenCalledWith({
      stoken: 'v2_secret',
      mid: 'mid_secret',
      account_id: '123456',
      login_uid: '123456',
      stuid: '123456',
    });

    const second = await service.selectRole({ token, selectedRoleKey: '100000002:cn_qd01' });
    expect(second).toMatchObject({ kind: 'success', role: roles[1] });
    await service.confirmBinding(identity(), second.kind === 'success' ? second.confirmCode : '');

    expect(database.tables.get('genshin_credential')).toHaveLength(1);
    expect(database.tables.get('genshin_credential')?.[0]).toMatchObject({
      ownerKey: 'onebot:1405359129',
      uid: '100000002',
      region: 'cn_qd01',
      version: 1,
      revokedAt: null,
    });
    expect(JSON.stringify(database.tables.get('genshin_credential'))).not.toContain('v2_secret');
    expect(JSON.stringify(database.tables.get('genshin_credential'))).not.toContain('cookie_token_secret');
    expect(database.tables.get('genshin_bind_challenge')?.[0]).toMatchObject({
      status: 'confirmed',
      pendingCredentialCipher: null,
      selectedRoleJson: null,
    });
  });

  it('runs manual sign-in for the bound UID only', async () => {
    const signIn = vi.fn(async () => ({ status: 'already_done', retcode: 0, message: '今天已经签到过了。', totalSignDay: 9 }));
    const { service, database } = createService({ signIn });
    const started = await service.startBinding(identity());
    await completeQrBinding(service, extractToken(started.link));

    await expect(service.manualSignIn(identity())).resolves.toMatchObject({
      role: { uid: '100000001' },
      status: 'already_done',
      totalSignDay: 9,
    });
    expect(signIn).toHaveBeenCalledTimes(1);
    expect(database.tables.get('genshin_signin_record')?.[0]).toMatchObject({
      uid: '100000001',
      trigger: 'manual',
      status: 'already_done',
      signDate: '1970-01-01',
    });
  });

  it.each(['manual', 'auto'] as const)('renews expired cookies before %s sign-in and saves them encrypted', async (trigger) => {
    const { service, database, client, kek } = createService();
    const row = await seedCredential({ database, kek, payload: { cookies: {
      stoken: 'v2_secret', mid: 'mid_secret', stuid: '123456',
      cookie_token: 'expired_cookie_token', account_id: '123456',
      ltoken: 'valid_ltoken', ltuid: '123456',
    } } });
    await database.set('genshin_credential', { id: row.id }, { lastFailureReason: 'login_expired: 请登录后重试（-100）' });
    client.signIn.mockImplementation(async (cookies: GenshinCookieFields) => {
      expect(cookies.cookie_token).toBe('renewed_cookie_token_secret');
      const stored = database.tables.get('genshin_credential')?.[0] as GenshinCredential;
      expect(decryptGenshinCredential(stored, kek).payload.cookies).toEqual(cookies);
      return { status: 'ok', retcode: 0, message: 'OK', totalSignDay: 14 };
    });

    if (trigger === 'auto') await service.runAutoSignIn();
    else await expect(service.manualSignIn(identity())).resolves.toMatchObject({ status: 'ok', totalSignDay: 14 });

    expect(client.signIn).toHaveBeenCalledTimes(1);
    expect(database.tables.get('genshin_signin_record')).toEqual([expect.objectContaining({ trigger, status: 'ok', retcode: 0 })]);
    const stored = database.tables.get('genshin_credential')?.[0] as GenshinCredential;
    expect(stored.lastFailureReason).toBeNull();
    expect(JSON.stringify(stored)).not.toContain('renewed_cookie_token_secret');
    expect(decryptGenshinCredential(stored, kek).payload.cookies).toMatchObject({ ltoken: 'valid_ltoken', stoken: 'v2_secret' });
    await service.runAutoSignIn();
    expect(client.signIn).toHaveBeenCalledTimes(1);
    expect(client.exchangeCookieToken).toHaveBeenCalledTimes(1);
  });

  it('records renewal failures and attempts renewal again on the next scheduled run', async () => {
    let now = 1_000;
    const { service, database, client, kek } = createService({ now: () => now });
    await seedCredential({ database, kek });
    client.exchangeCookieToken.mockRejectedValueOnce(new GenshinTakumiError('登录状态失效，请重新登录', {
      retcode: -100,
      diagnostic: 'GET /account/auth/api/getCookieAccountInfoBySToken status=200 retcode=-100 stoken=v2_secret',
    }));

    await service.runAutoSignIn();

    expect(client.signIn).not.toHaveBeenCalled();
    expect(database.tables.get('genshin_signin_record')?.[0]).toMatchObject({
      status: 'failed', retcode: -100,
      message: expect.stringContaining('/account/auth/api/getCookieAccountInfoBySToken'),
    });
    expect(database.tables.get('genshin_auth_audit')?.[0]?.reason).toContain('status=200 retcode=-100');
    expect(JSON.stringify([...database.tables.values()])).not.toContain('v2_secret');
    now += 86_400_000;
    await service.runAutoSignIn();
    expect(database.tables.get('genshin_signin_record')?.[1]).toMatchObject({ status: 'ok', signDate: '1970-01-02' });
  });

  it('does not save refreshed credentials or sign after the binding is revoked during renewal', async () => {
    const { service, database, client, kek } = createService();
    await seedCredential({ database, kek });
    client.exchangeCookieToken.mockImplementation(async (cookies: GenshinCookieFields) => {
      await service.unbind(identity());
      return { ...cookies, cookie_token: 'renewed_cookie_token_secret', account_id: '123456' };
    });

    await expect(service.manualSignIn(identity())).rejects.toThrow('原神绑定状态已变化');

    expect(client.signIn).not.toHaveBeenCalled();
    expect(database.tables.get('genshin_credential')?.[0]).toMatchObject({ revokedAt: 1_000, credentialCipher: '', credentialMeta: '' });
  });

  it('queries the live status for the bound UID and records credential use', async () => {
    const fetchDailyNote = vi.fn(async () => dailyNote());
    const { service, database } = createService({ fetchDailyNote });
    const started = await service.startBinding(identity());
    await completeQrBinding(service, extractToken(started.link));

    await expect(service.queryStatus(identity())).resolves.toMatchObject({
      role: { uid: '100000001', region: 'cn_gf01' },
      note: { currentResin: 172, currentHomeCoin: 2_180 },
      queriedAt: 1_000,
    });

    expect(fetchDailyNote).toHaveBeenCalledWith(
      expect.objectContaining({ stoken: 'v2_secret' }),
      expect.objectContaining({ uid: '100000001', region: 'cn_gf01' }),
      undefined,
    );
    expect(database.tables.get('genshin_credential')?.[0]).toMatchObject({
      lastUsedAt: 1_000,
      lastFailureReason: null,
    });
    expect(database.tables.get('genshin_auth_audit')).toContainEqual(expect.objectContaining({
      eventType: 'status_queried',
      status: 'ok',
    }));
  });

  it('stores a human-verification challenge and consumes it on the next status query', async () => {
    const required = new GenshinDailyNoteVerificationRequiredError({
      gt: 'geetest-id',
      challenge: 'geetest-challenge',
      path: '/game_record/app/genshin/api/index',
    }, 1034);
    const fetchDailyNote = vi.fn()
      .mockRejectedValueOnce(required)
      .mockResolvedValueOnce(dailyNote());
    const verifyDailyNoteChallenge = vi.fn(async () => 'xrpc-verified-challenge');
    const { service, database } = createService({ fetchDailyNote, verifyDailyNoteChallenge });
    const started = await service.startBinding(identity());
    await completeQrBinding(service, extractToken(started.link));

    let verificationLink = '';
    await service.queryStatus(identity()).catch((error: Error) => {
      verificationLink = error.message.match(/https:\/\/genshin\.example\/\S+/)?.[0] ?? '';
    });
    expect(verificationLink).toContain('/genshin/bind/status-verification?token=');
    const token = extractToken(verificationLink);
    expect(database.tables.get('genshin_credential')?.[0]?.lastFailureReason).toBe('米游社实时便笺要求人机验证。');
    expect(JSON.stringify(database.tables.get('genshin_credential'))).not.toContain(token);
    await expect(service.resolveStatusVerificationPage(token)).resolves.toEqual({
      token,
      gt: 'geetest-id',
      challenge: 'geetest-challenge',
    });

    await service.completeStatusVerification(token, 'geetest-validate');
    await expect(service.queryStatus(identity())).resolves.toMatchObject({
      note: { currentResin: 172 },
    });

    expect(verifyDailyNoteChallenge).toHaveBeenCalledWith(
      expect.objectContaining({ ltoken: 'ltoken_secret' }),
      {
        gt: 'geetest-id',
        challenge: 'geetest-challenge',
        path: '/game_record/app/genshin/api/index',
      },
      'geetest-validate',
    );
    expect(fetchDailyNote).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ uid: '100000001' }),
      {
        challenge: 'xrpc-verified-challenge',
        path: '/game_record/app/genshin/api/index',
      },
    );
    expect(database.tables.get('genshin_status_verification')?.[0]).toMatchObject({
      status: 'consumed',
      gt: '',
      challenge: '',
      verifiedChallenge: null,
    });
    expect(JSON.stringify(database.tables.get('genshin_status_verification'))).not.toContain(token);
  });

  it('does not resurrect a credential unbound while legacy tokens are being completed', async () => {
    let releaseCompletion!: () => void;
    const completionGate = new Promise<void>((resolve) => {
      releaseCompletion = resolve;
    });
    const completeAccountTokens = vi.fn(async (cookies: GenshinCookieFields) => {
      await completionGate;
      return {
        ...cookies,
        account_id: '123456',
        cookie_token: 'cookie-token',
        ltoken: 'ltoken-value',
        ltuid: '123456',
      };
    });
    const fetchDailyNote = vi.fn(async () => dailyNote());
    const { service, database, kek } = createService({ completeAccountTokens, fetchDailyNote });
    await seedCredential({ database, kek });

    const query = service.queryStatus(identity());
    await vi.waitFor(() => expect(completeAccountTokens).toHaveBeenCalledTimes(1));
    await service.unbind(identity());
    releaseCompletion();

    await expect(query).rejects.toThrow('原神绑定状态已变化');
    expect(database.tables.get('genshin_credential')?.[0]).toMatchObject({
      revokedAt: 1_000,
      credentialCipher: '',
      credentialMeta: '',
    });
    expect(fetchDailyNote).not.toHaveBeenCalled();
  });

  it('does not roll a concurrent rebind back to the legacy credential snapshot', async () => {
    let releaseCompletion!: () => void;
    const completionGate = new Promise<void>((resolve) => {
      releaseCompletion = resolve;
    });
    const completeAccountTokens = vi.fn(async (cookies: GenshinCookieFields) => {
      await completionGate;
      return {
        ...cookies,
        account_id: '123456',
        cookie_token: 'old-cookie-token',
        ltoken: 'old-ltoken',
        ltuid: '123456',
      };
    });
    const fetchDailyNote = vi.fn(async () => dailyNote());
    const { service, database, kek } = createService({ completeAccountTokens, fetchDailyNote });
    await seedCredential({ database, kek });
    const oldRow = database.tables.get('genshin_credential')?.[0];
    if (!oldRow) throw new Error('missing seeded credential');

    const query = service.queryStatus(identity());
    await vi.waitFor(() => expect(completeAccountTokens).toHaveBeenCalledTimes(1));
    const newRole = role({ uid: '200000001', nickname: '新旅行者' });
    const newPayload: GenshinCredentialPayload = {
      cookies: {
        stoken: 'new-stoken',
        mid: 'new-mid',
        stuid: '654321',
        account_id: '654321',
        cookie_token: 'new-cookie-token',
        ltoken: 'new-ltoken',
        ltuid: '654321',
      },
    };
    const newEnvelope = encryptEnvelopeJson(
      newPayload,
      credentialAad(identity().ownerKey, Number(oldRow.id)),
      kek,
    );
    await database.set('genshin_credential', { id: oldRow.id }, {
      uid: newRole.uid,
      nickname: newRole.nickname,
      version: Number(oldRow.version) + 1,
      credentialCipher: newEnvelope.cipherText,
      credentialMeta: newEnvelope.meta,
      revokedAt: null,
    });
    releaseCompletion();

    await expect(query).rejects.toThrow('原神绑定状态已变化');
    const current = database.tables.get('genshin_credential')?.[0];
    expect(current).toMatchObject({
      uid: '200000001',
      nickname: '新旅行者',
      version: 2,
      revokedAt: null,
      credentialCipher: newEnvelope.cipherText,
      credentialMeta: newEnvelope.meta,
    });
    expect(fetchDailyNote).not.toHaveBeenCalled();
  });

  it('tracks qr scanned state before app confirmation', async () => {
    const { service, database, client } = createService({
      qrResults: [
        { status: 'Init' },
        { status: 'Scanned' },
        { status: 'Confirmed', cookies: { stoken: 'v2_secret', mid: 'mid_secret', account_id: '123456', login_uid: '123456', stuid: '123456' } },
      ],
    });
    const started = await service.startBinding(identity());
    const token = extractToken(started.link);
    await service.resolveBindPageChallenge(token);

    await expect(service.pollQrLogin(token)).resolves.toMatchObject({ kind: 'pending' });
    await expect(service.pollQrLogin(token)).resolves.toMatchObject({ kind: 'scanned' });
    expect(database.tables.get('genshin_bind_challenge')?.[0]).toMatchObject({ status: 'qr_scanned' });

    await expect(service.pollQrLogin(token)).resolves.toMatchObject({ kind: 'success' });
    expect(client.queryQrLogin).toHaveBeenCalledTimes(3);
  });

  it('expires the binding challenge when the mihoyo qr ticket expires', async () => {
    const { service, database } = createService({
      qrResults: [{ status: 'Expired' }],
    });
    const started = await service.startBinding(identity());
    const token = extractToken(started.link);
    await service.resolveBindPageChallenge(token);

    await expect(service.pollQrLogin(token)).rejects.toThrow('二维码已过期，请重新发送“原神绑定”。');
    expect(database.tables.get('genshin_bind_challenge')?.[0]).toMatchObject({
      status: 'expired',
      qrTicket: null,
      qrUrl: null,
    });
  });
});
