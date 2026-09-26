import './hbu-jw-fixture.js';
import { describe, expect, it } from 'vitest';
import {
  HbuJwLoginError,
  type HbuJwCasChallenge
} from '../src/plugins/hbu-jw/jw-client.js';
import type {
  SerializedCookieJar
} from '../src/plugins/hbu-jw/types.js';
import { cookieJar, createService, extractToken, identity } from './hbu-jw-fixture.js';

describe('hbu-jw binding service', () => {
  it('creates one active challenge and cancels the previous one for the same QQ', async () => {
    const { service, database } = createService();

    await service.startBinding(identity());
    await service.startBinding(identity());

    expect(database.tables.get('hbu_jw_bind_challenge')).toMatchObject([
      { ownerKey: 'onebot:1405359129', status: 'cancelled' },
      { ownerKey: 'onebot:1405359129', status: 'created' },
    ]);
  });

  it('submits credentials once, stores encrypted pending state, and reuses the completed result', async () => {
    const { service, database, login } = createService();
    const started = await service.startBinding(identity());
    const token = extractToken(started.link);

    const result = await service.submitCredentials({
      token,
      username: 'student-1',
      password: 'secret-password',
      persistCredentialConsent: true,
    });

    expect(result).toMatchObject({ qqUserId: '1405359129' });
    const [challenge] = database.tables.get('hbu_jw_bind_challenge') ?? [];
    expect(challenge).toMatchObject({ status: 'login_succeeded' });
    expect(JSON.stringify(challenge)).not.toContain('secret-password');
    const repeated = await service.submitCredentials({
      token,
      username: 'student-2',
      password: 'other-password',
      persistCredentialConsent: true,
    });
    expect(repeated).toEqual(result);
    expect(login).toHaveBeenCalledTimes(1);
  });

  it('resolves a submitted challenge as a reusable GET success page', async () => {
    const { service, database } = createService();
    const started = await service.startBinding(identity());
    const token = extractToken(started.link);

    const result = await service.submitCredentials({
      token,
      username: 'student-1',
      password: 'secret-password',
      persistCredentialConsent: true,
    });

    const challenge = await service.resolveBindPageChallenge(token);
    expect(challenge).toMatchObject({
      qqUserId: '1405359129',
      state: 'success',
      confirmCode: result.confirmCode,
    });
    const [row] = database.tables.get('hbu_jw_bind_challenge') ?? [];
    expect(row.pendingConfirmCodeCipher).toEqual(expect.any(String));
    expect(row.pendingConfirmCodeMeta).toEqual(expect.any(String));
    expect(JSON.stringify(row)).not.toContain(result.confirmCode);
  });

  it('persists an owner-scoped CAS SMS challenge and completes binding from the web form', async () => {
    const casChallenge: HbuJwCasChallenge = {
      version: 1,
      username: '20231202052',
      casSession: { version: 1, cookies: [{ name: 'CASSESSION', value: 'cas-secret' }] },
      verification: {
        uid: 'two-verify-uid',
        phone: '13900139000',
        twoVerifyType: 'REMOTE_LOGIN',
        isCommonIP: false,
      },
    };
    const { service, database, completeSmsLogin } = createService({
      beginLogin: async () => ({
        kind: 'awaiting_sms',
        challenge: casChallenge,
        maskedPhone: '139****9000',
        resendAvailableAt: 121_000,
      }),
      completeSmsLogin: async () => ({
        kind: 'authenticated',
        cookieJar: cookieJar('cas-academic'),
        casSession: { version: 1, cookies: [{ name: 'CASTGC', value: 'tgt-secret' }] },
      }),
    });
    const started = await service.startBinding(identity());
    const token = extractToken(started.link);

    const submitted = await service.submitCredentials({
      token,
      username: '20231202052',
      password: 'secret-password',
      persistCredentialConsent: true,
    });
    expect(submitted).toMatchObject({ state: 'sms', confirmCode: '' });
    await expect(service.resolveBindPageChallenge(token)).resolves.toMatchObject({
      state: 'sms',
      maskedPhone: '139****9000',
      resendAvailableAt: 121_000,
    });
    const waitingRow = database.tables.get('hbu_jw_bind_challenge')?.[0];
    expect(waitingRow).toMatchObject({ status: 'awaiting_sms', maskedPhone: '139****9000' });
    expect(JSON.stringify(waitingRow)).not.toContain('13900139000');
    expect(JSON.stringify(waitingRow)).not.toContain('secret-password');

    const verified = await service.submitSmsCode(token, '123456');
    expect(completeSmsLogin).toHaveBeenCalledWith(expect.objectContaining({ username: '20231202052' }), 'secret-password', '123456');
    expect(verified.state).toBe('success');
    await service.confirmBinding(identity(), verified.confirmCode);
    const session = database.tables.get('hbu_jw_session')?.[0];
    expect(session).toMatchObject({ status: 'active', casSessionCipher: expect.any(String) });
    expect(JSON.stringify(session)).not.toContain('tgt-secret');
  });

  it('expires a persisted CAS session at the three-day boundary', async () => {
    let currentNow = 1_000;
    const { service, database, login } = createService({
      now: () => currentNow,
      login: async () => ({
        kind: 'authenticated',
        cookieJar: cookieJar('session'),
        casSession: { version: 1, cookies: [{ name: 'CASTGC', value: `tgt-${currentNow}` }] },
        casAuthenticatedAt: currentNow,
      }),
    });
    const started = await service.startBinding(identity());
    const submitted = await service.submitCredentials({
      token: extractToken(started.link),
      username: '20231202052',
      password: 'secret-password',
      persistCredentialConsent: true,
    });
    await service.confirmBinding(identity(), submitted.confirmCode);
    login.mockClear();

    currentNow += 259_200_000;
    await expect(service.getStatus(identity())).resolves.toContain('CAS 登录态已超过三天');
    await expect(service.ensureAuthenticated(identity())).resolves.toMatchObject({ kind: 'authenticated' });
    expect(login).toHaveBeenCalledTimes(1);
    expect(database.tables.get('hbu_jw_session')?.[0]).toMatchObject({
      casAuthenticatedAt: currentNow,
      casExpiresAt: currentNow + 259_200_000,
    });
  });

  it('uses a device-scoped webhook token to complete the current SMS challenge', async () => {
    const casChallenge: HbuJwCasChallenge = {
      version: 1,
      username: '20231202052',
      casSession: { version: 1, cookies: [{ name: 'CASSESSION', value: 'cas-secret' }] },
      verification: {
        uid: 'two-verify-uid',
        phone: '13900139000',
        twoVerifyType: 'REMOTE_LOGIN',
        isCommonIP: false,
      },
    };
    const { service, database, completeSmsLogin } = createService({
      beginLogin: async () => ({
        kind: 'awaiting_sms',
        challenge: casChallenge,
        maskedPhone: '139****9000',
        resendAvailableAt: 121_000,
      }),
      completeSmsLogin: async () => ({
        kind: 'authenticated',
        cookieJar: cookieJar('automatic-session'),
      }),
    });
    const tokens = await service.getSmsAutomationTokens(identity().ownerKey);
    await expect(service.getSmsAutomationTokens(identity().ownerKey)).resolves.toEqual(tokens);
    expect(tokens.ios).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(tokens.android).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(database.tables.get('hbu_jw_sms_device')).toHaveLength(2);
    expect(JSON.stringify(database.tables.get('hbu_jw_sms_device'))).not.toContain(tokens.ios);

    const started = await service.startBinding(identity());
    const token = extractToken(started.link);
    await service.submitCredentials({
      token,
      username: '20231202052',
      password: 'secret-password',
      persistCredentialConsent: true,
    });
    await service.ingestSmsMessage(tokens.ios, '【河北大学】验证码 654321，五分钟内有效');

    expect(completeSmsLogin).toHaveBeenCalledWith(expect.objectContaining({ username: '20231202052' }), 'secret-password', '654321');
    await expect(service.resolveBindPageChallenge(token)).resolves.toMatchObject({ state: 'success' });
    await expect(service.ingestSmsMessage(tokens.android, '【河北大学】验证码 123456'))
      .rejects.toThrow('当前没有唯一的等待中短信验证事务');
  });

  it('creates a one-time SMS link when an account-scoped CAS session expires', async () => {
    const casChallenge: HbuJwCasChallenge = {
      version: 1,
      username: '20231202052',
      casSession: { version: 1, cookies: [{ name: 'CASSESSION', value: 'cas-secret' }] },
      verification: {
        uid: 'two-verify-uid',
        phone: '13900139000',
        twoVerifyType: 'REMOTE_LOGIN',
        isCommonIP: false,
      },
    };
    let loginAttempt = 0;
    let sessionIsValid = false;
    const { service, database, completeSmsLogin } = createService({
      validate: async () => sessionIsValid,
      beginLogin: async () => {
        loginAttempt += 1;
        if (loginAttempt === 1) {
          return {
            kind: 'authenticated',
            cookieJar: cookieJar('initial-session'),
            casSession: { version: 1, cookies: [{ name: 'CASTGC', value: 'initial-tgt' }] },
          };
        }
        return {
          kind: 'awaiting_sms',
          challenge: casChallenge,
          maskedPhone: '139****9000',
          resendAvailableAt: 121_000,
        };
      },
      completeSmsLogin: async () => {
        sessionIsValid = true;
        return {
          kind: 'authenticated',
          cookieJar: cookieJar('renewed-session'),
          casSession: { version: 1, cookies: [{ name: 'CASTGC', value: 'renewed-tgt' }] },
        };
      },
    });
    const owner = identity();
    const started = await service.startBinding(owner);
    const submitted = await service.submitCredentials({
      token: extractToken(started.link),
      username: '20231202052',
      password: 'secret-password',
      persistCredentialConsent: true,
    });
    await service.confirmBinding(owner, submitted.confirmCode);

    const expired = await service.ensureAuthenticated(owner);
    expect(expired).toMatchObject({ kind: 'unavailable' });
    if (expired.kind !== 'unavailable') throw new Error('expected CAS reauthentication');
    expect(expired.reason).toContain('139****9000');
    const reauthLink = expired.reason.match(/https:\/\/bot\.example\S+/)?.[0] ?? '';
    const reauthToken = extractToken(reauthLink);
    await expect(service.resolveBindPageChallenge(reauthToken)).resolves.toMatchObject({
      purpose: 'reauth',
      state: 'sms',
      maskedPhone: '139****9000',
    });

    await expect(service.submitSmsCode(reauthToken, '654321')).resolves.toMatchObject({
      state: 'success',
      confirmCode: '',
    });
    expect(completeSmsLogin).toHaveBeenCalledWith(expect.objectContaining({ username: '20231202052' }), 'secret-password', '654321');
    await expect(service.ensureAuthenticated(owner)).resolves.toMatchObject({
      kind: 'authenticated',
      cookieJar: { cookies: [{ name: 'JSESSIONID', value: 'renewed-session' }] },
    });
    expect(database.tables.get('hbu_jw_bind_challenge')?.at(-1)).toMatchObject({
      purpose: 'reauth',
      status: 'login_succeeded',
    });
  });

  it('resolves an in-flight submission as a pending GET page', async () => {
    let markLoginStarted!: () => void;
    const loginStarted = new Promise<void>((resolve) => {
      markLoginStarted = resolve;
    });
    let resolveLogin!: (value: { kind: 'authenticated'; cookieJar: SerializedCookieJar }) => void;
    const loginResult = new Promise<{ kind: 'authenticated'; cookieJar: SerializedCookieJar }>((resolve) => {
      resolveLogin = resolve;
    });
    const { service } = createService({
      login: async () => {
        markLoginStarted();
        return loginResult;
      },
    });
    const started = await service.startBinding(identity());
    const token = extractToken(started.link);

    const submit = service.submitCredentials({
      token,
      username: 'student-1',
      password: 'secret-password',
      persistCredentialConsent: true,
    });
    await loginStarted;

    await expect(service.resolveBindPageChallenge(token)).resolves.toMatchObject({
      qqUserId: '1405359129',
      state: 'pending',
    });

    resolveLogin({ kind: 'authenticated', cookieJar: cookieJar() });
    await submit;
  });

  it('clears pending encrypted state when a newer binding cancels an old challenge', async () => {
    const { service, database } = createService();
    const started = await service.startBinding(identity());
    await service.submitCredentials({
      token: extractToken(started.link),
      username: 'student-1',
      password: 'secret-password',
      persistCredentialConsent: true,
    });

    await service.startBinding(identity());

    expect(database.tables.get('hbu_jw_bind_challenge')?.[0]).toMatchObject({
      status: 'cancelled',
      confirmCodeHash: null,
      pendingConfirmCodeCipher: null,
      pendingConfirmCodeMeta: null,
      pendingCookieJarCipher: null,
      pendingCredentialCipher: null,
      pendingCredentialMeta: null,
    });
  });

  it('surfaces structured jw login failures without consuming the bind challenge', async () => {
    const { service, database } = createService({
      login: async () => {
        throw new HbuJwLoginError('账号不存在', {
          code: 'login_rejected',
          diagnostic: 'login_submit status=200 redirect=none message=账号不存在',
          category: 'credential',
        });
      },
    });
    const started = await service.startBinding(identity());

    await expect(service.submitCredentials({
      token: extractToken(started.link),
      username: 'student-1',
      password: 'secret-password',
      persistCredentialConsent: true,
    })).rejects.toThrow('账号不存在');

    expect(database.tables.get('hbu_jw_bind_challenge')?.[0]).toMatchObject({
      status: 'created',
      errorMessage: 'login_rejected: login_submit status=200 redirect=none message=账号不存在',
    });
    expect(database.tables.get('hbu_jw_auth_audit')?.at(-1)).toMatchObject({
      eventType: 'jw_login_failed',
      status: 'failed',
      reason: 'login_rejected: login_submit status=200 redirect=none message=账号不存在',
    });
  });

  it('requires same QQ and same channel before finalizing the binding', async () => {
    const { service, database } = createService();
    const started = await service.startBinding(identity());
    const token = extractToken(started.link);
    const submitted = await service.submitCredentials({
      token,
      username: 'student-1',
      password: 'secret-password',
      persistCredentialConsent: true,
    });

    await expect(service.confirmBinding(identity({ ownerKey: 'onebot:2', qqUserId: '2' }), submitted.confirmCode)).rejects.toThrow('没有待确认');
    await expect(service.confirmBinding(identity({ channelId: 'group:200' }), submitted.confirmCode)).rejects.toThrow('原群聊');

    await service.confirmBinding(identity(), submitted.confirmCode);
    expect(database.tables.get('hbu_jw_session')).toHaveLength(1);
    expect(database.tables.get('hbu_jw_credential')).toHaveLength(1);
    expect(JSON.stringify(database.tables.get('hbu_jw_credential'))).not.toContain('secret-password');
    expect(database.tables.get('hbu_jw_bind_challenge')?.[0]).toMatchObject({
      status: 'confirmed',
      confirmCodeHash: null,
      pendingConfirmCodeCipher: null,
      pendingConfirmCodeMeta: null,
      pendingCookieJarCipher: null,
      pendingCredentialCipher: null,
      pendingCredentialMeta: null,
    });
  });

  it('automatically logs in again when the cached session is expired', async () => {
    let validateCalls = 0;
    const { service, login } = createService({
      validate: async () => {
        validateCalls += 1;
        return validateCalls > 1;
      },
      login: async () => ({ kind: 'authenticated', cookieJar: cookieJar('fresh') }),
    });
    const started = await service.startBinding(identity());
    const submitted = await service.submitCredentials({
      token: extractToken(started.link),
      username: 'student-1',
      password: 'secret-password',
      persistCredentialConsent: true,
    });
    await service.confirmBinding(identity(), submitted.confirmCode);

    const result = await service.ensureAuthenticated(identity());

    expect(result).toEqual({
      kind: 'authenticated',
      cookieJar: cookieJar('fresh'),
      credentialVersion: 1,
    });
    expect(login).toHaveBeenCalledTimes(2);
  });

  it('does not start a duplicate validation transaction for a shared broker session', async () => {
    const { service, validate } = createService({ usesSharedBroker: true });
    const owner = identity();
    const started = await service.startBinding(owner);
    const submitted = await service.submitCredentials({
      token: extractToken(started.link),
      username: 'student-1',
      password: 'secret-password',
      persistCredentialConsent: true,
    });
    await service.confirmBinding(owner, submitted.confirmCode);
    validate.mockClear();

    await expect(service.ensureAuthenticated(owner)).resolves.toMatchObject({ kind: 'authenticated' });
    expect(validate).not.toHaveBeenCalled();
  });

  it('keeps saved credentials retryable when automatic login fails upstream', async () => {
    let loginCalls = 0;
    const { service, database } = createService({
      validate: async () => false,
      login: async () => {
        loginCalls += 1;
        if (loginCalls === 1) return { kind: 'authenticated', cookieJar: cookieJar('initial') };
        throw new HbuJwLoginError('教务登录入口返回 HTTP 503，自动登录暂时无法完成。', {
          code: 'login_page_failed',
          diagnostic: 'login_page status=503',
          category: 'upstream',
        });
      },
    });
    const started = await service.startBinding(identity());
    const submitted = await service.submitCredentials({
      token: extractToken(started.link),
      username: 'student-1',
      password: 'secret-password',
      persistCredentialConsent: true,
    });
    await service.confirmBinding(identity(), submitted.confirmCode);

    await expect(service.ensureAuthenticated(identity())).resolves.toEqual({
      kind: 'unavailable',
      reason: '教务登录入口返回 HTTP 503，自动登录暂时无法完成。',
    });
    expect(database.tables.get('hbu_jw_session')?.[0]).toMatchObject({
      status: 'expired',
      lastFailureReason: '教务登录入口返回 HTTP 503，自动登录暂时无法完成。',
    });
    expect(database.tables.get('hbu_jw_credential')?.[0]?.lastFailureReason).toBeNull();
    expect(database.tables.get('hbu_jw_auth_audit')?.at(-1)).toMatchObject({
      eventType: 'credential_refresh_failed',
      reason: 'login_page_failed: login_page status=503',
    });
  });

  it('marks saved credentials invalid only when the login provider rejects them', async () => {
    let loginCalls = 0;
    const { service, database } = createService({
      validate: async () => false,
      login: async () => {
        loginCalls += 1;
        if (loginCalls === 1) return { kind: 'authenticated', cookieJar: cookieJar('initial') };
        throw new HbuJwLoginError('河北大学 WebVPN 拒绝了账号或密码，请确认统一认证密码后重新绑定。', {
          code: 'webvpn_invalid_account',
          diagnostic: 'webvpn error=INVALID_ACCOUNT',
          category: 'credential',
        });
      },
    });
    const started = await service.startBinding(identity());
    const submitted = await service.submitCredentials({
      token: extractToken(started.link),
      username: 'student-1',
      password: 'secret-password',
      persistCredentialConsent: true,
    });
    await service.confirmBinding(identity(), submitted.confirmCode);

    await expect(service.ensureAuthenticated(identity())).resolves.toEqual({
      kind: 'invalid',
      reason: '河北大学 WebVPN 拒绝了账号或密码，请确认统一认证密码后重新绑定。',
    });
    expect(database.tables.get('hbu_jw_session')?.[0]).toMatchObject({
      status: 'invalid',
      lastFailureReason: '河北大学 WebVPN 拒绝了账号或密码，请确认统一认证密码后重新绑定。',
    });
    expect(database.tables.get('hbu_jw_credential')?.[0]?.lastFailureReason).toBe('webvpn_invalid_account: webvpn error=INVALID_ACCOUNT');
    expect(database.tables.get('hbu_jw_auth_audit')?.at(-1)).toMatchObject({
      eventType: 'credential_refresh_rejected',
    });

    await expect(service.ensureAuthenticated(identity())).resolves.toMatchObject({ kind: 'invalid' });
    expect(loginCalls).toBe(2);
  });

  it('unbind revokes credentials and removes the current QQ session only', async () => {
    const { service, database } = createService();
    const started = await service.startBinding(identity());
    const submitted = await service.submitCredentials({
      token: extractToken(started.link),
      username: 'student-1',
      password: 'secret-password',
      persistCredentialConsent: true,
    });
    await service.confirmBinding(identity(), submitted.confirmCode);

    await service.unbind(identity());

    expect(database.tables.get('hbu_jw_session')).toEqual([]);
    expect(database.tables.get('hbu_jw_credential')?.[0]).toMatchObject({
      ownerKey: 'onebot:1405359129',
      credentialCipher: '',
      credentialMeta: '',
      revokedAt: 1_000,
    });
    expect(database.tables.get('hbu_jw_bind_challenge')?.[0]).toMatchObject({
      confirmCodeHash: null,
      pendingCookieJarCipher: null,
      pendingCredentialCipher: null,
      pendingCredentialMeta: null,
    });
  });

  it('allows the same QQ to bind again after unbinding', async () => {
    const { service, database } = createService();
    const first = await service.startBinding(identity());
    const firstSubmitted = await service.submitCredentials({
      token: extractToken(first.link),
      username: 'student-1',
      password: 'secret-password',
      persistCredentialConsent: true,
    });
    await service.confirmBinding(identity(), firstSubmitted.confirmCode);
    await service.unbind(identity());

    const second = await service.startBinding(identity());
    const secondSubmitted = await service.submitCredentials({
      token: extractToken(second.link),
      username: 'student-1',
      password: 'new-secret-password',
      persistCredentialConsent: true,
    });
    await service.confirmBinding(identity(), secondSubmitted.confirmCode);

    expect(database.tables.get('hbu_jw_credential')).toHaveLength(1);
    expect(database.tables.get('hbu_jw_credential')?.[0]).toMatchObject({
      ownerKey: 'onebot:1405359129',
      revokedAt: null,
      version: 2,
    });
  });

  it('clears academic cache when confirming a new binding', async () => {
    const { service, database } = createService();
    const first = await service.startBinding(identity());
    const firstSubmitted = await service.submitCredentials({
      token: extractToken(first.link),
      username: 'student-1',
      password: 'secret-password',
      persistCredentialConsent: true,
    });
    await service.confirmBinding(identity(), firstSubmitted.confirmCode);
    database.tables.set('hbu_jw_academic_item', [
      {
        id: 1,
        recordKey: 'old-score',
        ownerKey: identity().ownerKey,
        credentialVersion: 1,
        dataKind: 'passing_score',
        scopeKey: 'all',
        position: 0,
        rawJson: '{"courseName":"旧缓存"}',
        sourceHash: 'hash',
        fetchedAt: 1_000,
        createdAt: 1_000,
        updatedAt: 1_000,
      },
    ]);
    database.tables.set('hbu_jw_academic_sync_state', [
      {
        id: 1,
        syncKey: `${identity().ownerKey}:1:passing_score:all`,
        ownerKey: identity().ownerKey,
        credentialVersion: 1,
        dataKind: 'passing_score',
        scopeKey: 'all',
        lastAttemptedAt: 1_000,
        lastSucceededAt: 1_000,
        lastFailureReason: null,
        rowCount: 1,
        sourceHash: 'hash',
        createdAt: 1_000,
        updatedAt: 1_000,
      },
    ]);

    const second = await service.startBinding(identity());
    const secondSubmitted = await service.submitCredentials({
      token: extractToken(second.link),
      username: 'student-1',
      password: 'new-secret-password',
      persistCredentialConsent: true,
    });
    await service.confirmBinding(identity(), secondSubmitted.confirmCode);

    expect(database.tables.get('hbu_jw_academic_item')).toEqual([]);
    expect(database.tables.get('hbu_jw_academic_sync_state')).toEqual([]);
    expect(database.tables.get('hbu_jw_credential')?.[0]).toMatchObject({ version: 2 });
  });
});
