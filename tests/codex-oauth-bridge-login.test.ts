import './codex-oauth-bridge-fixture.js';
import { describe, expect, it, vi } from 'vitest';
import {
  decodeJwtExpiresAtMs
} from '../src/plugins/codex-oauth/service.js';
import { createService, createTempDir, fakeJwt, readCodexAuth, writeCodexAuth } from './codex-oauth-bridge-fixture.js';

describe('Codex managed authentication', () => {


  it('reports missing Codex ChatGPT auth without token material', async () => {
    const dir = createTempDir();
    const status = await createService(dir).getAdminStatus({ probe: true });

    expect(status).toMatchObject({
      authKind: 'codex_oauth',
      authStatus: 'unauthenticated',
      accountLabel: null,
      tokenExpiresAt: null,
    });
    expect(status.authError).toContain('控制台 Codex Tab');
    expect(JSON.stringify(status)).not.toContain('access_token');
    expect(JSON.stringify(status)).not.toContain('refresh_token');
  });


  it('starts and completes a managed Codex OAuth device login without exposing token material', async () => {
    const dir = createTempDir();
    const accessToken = fakeJwt({
      exp: Math.floor(Date.now() / 1000) + 3600,
      client_id: 'codex-client',
      'https://api.openai.com/profile': { email: 'managed@example.test' },
    });
    const idToken = fakeJwt({
      exp: Math.floor(Date.now() / 1000) + 3600,
      aud: ['codex-client'],
      email: 'managed@example.test',
      'https://api.openai.com/auth': {
        chatgpt_account_id: 'acct-managed',
        chatgpt_plan_type: 'pro',
      },
    });
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === 'https://auth.openai.com/api/accounts/deviceauth/usercode') {
        expect(init?.headers).toMatchObject({ 'Content-Type': 'application/json' });
        expect(JSON.parse(String(init?.body))).toMatchObject({
          client_id: expect.any(String),
        });
        return new Response(JSON.stringify({
          device_auth_id: 'device-123',
          user_code: 'ABCD-EFGH',
          interval: '1',
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === 'https://auth.openai.com/api/accounts/deviceauth/token') {
        expect(init?.headers).toMatchObject({ 'Content-Type': 'application/json' });
        expect(JSON.parse(String(init?.body))).toEqual({
          device_auth_id: 'device-123',
          user_code: 'ABCD-EFGH',
        });
        return new Response(JSON.stringify({
          authorization_code: 'auth-code-123',
          code_challenge: 'challenge-from-codex',
          code_verifier: 'verifier-from-codex',
        }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === 'https://auth.openai.com/oauth/token') {
        expect(String(init?.body)).toContain('grant_type=authorization_code');
        expect(String(init?.body)).toContain('code=auth-code-123');
        expect(String(init?.body)).toContain('code_verifier=');
        return new Response(JSON.stringify({
          access_token: accessToken,
          refresh_token: 'managed-refresh',
          id_token: idToken,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const service = createService(dir);
    const started = await service.startLogin();
    expect(started).toMatchObject({
      authKind: 'codex_oauth',
      authStatus: 'pending',
      attempt: {
        userCode: 'ABCD-EFGH',
        verificationUri: 'https://auth.openai.com/codex/device',
        state: 'pending',
      },
    });
    expect(JSON.stringify(started)).not.toContain(accessToken);

    const polled = await service.pollLogin(started.attempt?.attemptId ?? '');
    const persisted = readCodexAuth(dir);
    expect(polled).toMatchObject({
      authKind: 'codex_oauth',
      authStatus: 'ready',
      accountLabel: 'managed@example.test',
      tokenExpiresAt: decodeJwtExpiresAtMs(accessToken),
      attempt: null,
    });
    expect(persisted.tokens.access_token).toBe(accessToken);
    expect(persisted.tokens.refresh_token).toBe('managed-refresh');
    expect(persisted.tokens.account_id).toBe('acct-managed');
    expect(JSON.stringify(polled)).not.toContain(accessToken);
    expect(JSON.stringify(polled)).not.toContain('managed-refresh');
  });


  it('keeps Codex OAuth device login pending while the Codex token endpoint returns 403', async () => {
    const dir = createTempDir();
    const fetchMock = vi.fn(async (url: string) => {
      if (url === 'https://auth.openai.com/api/accounts/deviceauth/usercode') {
        return new Response(JSON.stringify({
          device_auth_id: 'device-403',
          user_code: 'WAIT-403',
          interval: '1',
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === 'https://auth.openai.com/api/accounts/deviceauth/token') {
        return new Response('', { status: 403 });
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const service = createService(dir);
    const started = await service.startLogin();
    const polled = await service.pollLogin(started.attempt?.attemptId ?? '');

    expect(polled).toMatchObject({
      authKind: 'codex_oauth',
      authStatus: 'pending',
      authError: null,
      attempt: {
        userCode: 'WAIT-403',
        state: 'pending',
      },
    });
  });


  it('surfaces OpenAI device-code errors without exposing token material', async () => {
    const dir = createTempDir();
    globalThis.fetch = vi.fn(async (url: string) => {
      if (url === 'https://auth.openai.com/api/accounts/deviceauth/usercode') {
        return new Response(JSON.stringify({
          error: {
            code: 'device_code_not_enabled',
            type: 'request_forbidden',
            message: 'Device code login is not enabled.',
          },
        }), { status: 404, headers: { 'Content-Type': 'application/json' } });
      }
      throw new Error(`unexpected fetch ${url}`);
    }) as typeof fetch;

    const service = createService(dir);
    await expect(service.startLogin()).rejects.toThrow(/device_code_not_enabled/);
    await expect(service.startLogin()).rejects.toThrow(/device code 登录需要/);
    await expect(service.startLogin()).rejects.not.toThrow(/access_token|refresh_token/i);
  });


  it('uses HTTPS_PROXY for Codex device-code requests', async () => {
    const dir = createTempDir();
    vi.stubEnv('HTTPS_PROXY', 'http://127.0.0.1:7897');
    vi.stubEnv('https_proxy', '');
    vi.stubEnv('NO_PROXY', '');
    vi.stubEnv('no_proxy', '');
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      device_auth_id: 'device-proxy',
      user_code: 'PROXY-123',
      interval: 5,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    globalThis.fetch = fetchMock as typeof fetch;

    await createService(dir).startLogin();

    expect(fetchMock).toHaveBeenCalledWith(
      'https://auth.openai.com/api/accounts/deviceauth/usercode',
      expect.objectContaining({
        dispatcher: expect.any(Object),
      }),
    );
  });


  it('respects NO_PROXY for Codex device-code requests', async () => {
    const dir = createTempDir();
    vi.stubEnv('HTTPS_PROXY', 'http://127.0.0.1:7897');
    vi.stubEnv('https_proxy', '');
    vi.stubEnv('NO_PROXY', 'auth.openai.com');
    vi.stubEnv('no_proxy', '');
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      device_auth_id: 'device-direct',
      user_code: 'DIRECT-12',
      interval: 5,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    globalThis.fetch = fetchMock as typeof fetch;

    await createService(dir).startLogin();

    expect(fetchMock.mock.calls[0]?.[1]).not.toHaveProperty('dispatcher');
  });


  it('refreshes near-expiry Codex OAuth tokens and preserves managed auth state atomically', async () => {
    const dir = createTempDir();
    const oldAccess = fakeJwt({
      exp: Math.floor(Date.now() / 1000) + 30,
      client_id: 'codex-client',
      'https://api.openai.com/profile': { email: 'tester@example.test' },
    });
    const oldRefresh = 'old-refresh-token';
    const newAccess = fakeJwt({ exp: Math.floor(Date.now() / 1000) + 3600, client_id: 'codex-client' });
    const newIdToken = fakeJwt({
      exp: Math.floor(Date.now() / 1000) + 3600,
      aud: ['codex-client'],
      email: 'tester@example.test',
      'https://api.openai.com/auth': {
        chatgpt_account_id: 'acct_123',
      },
    });
    writeCodexAuth(dir, {
      auth_mode: 'chatgpt',
      tokens: {
        access_token: oldAccess,
        refresh_token: oldRefresh,
        id_token: fakeJwt({ exp: Math.floor(Date.now() / 1000) + 3600, aud: ['codex-client'] }),
        account_id: 'acct_123',
      },
    });

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe('https://auth.openai.com/oauth/token');
      expect(String(init?.body)).toContain('grant_type=refresh_token');
      expect(String(init?.body)).toContain('client_id=codex-client');
      expect(String(init?.body)).toContain(`refresh_token=${oldRefresh}`);
      return new Response(JSON.stringify({
        access_token: newAccess,
        refresh_token: 'new-refresh-token',
        id_token: newIdToken,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const status = await createService(dir).getAdminStatus({ probe: true });
    const persisted = readCodexAuth(dir);

    expect(status).toMatchObject({
      authKind: 'codex_oauth',
      authStatus: 'ready',
      accountLabel: 'tester@example.test',
      authError: null,
      tokenExpiresAt: decodeJwtExpiresAtMs(newAccess),
    });
    expect(persisted.tokens.access_token).toBe(newAccess);
    expect(persisted.tokens.refresh_token).toBe('new-refresh-token');
    expect(persisted.tokens.account_id).toBe('acct_123');
    expect(JSON.stringify(status)).not.toContain(oldAccess);
    expect(JSON.stringify(status)).not.toContain(newAccess);
    expect(JSON.stringify(status)).not.toContain(oldRefresh);
  });


  it('refreshes Codex OAuth tokens and retries ChatGPT backend responses after upstream 401', async () => {
    const dir = createTempDir();
    const oldAccess = fakeJwt({ exp: Math.floor(Date.now() / 1000) + 3600, client_id: 'codex-client' });
    const oldRefresh = 'old-refresh-token';
    const newAccess = fakeJwt({ exp: Math.floor(Date.now() / 1000) + 7200, client_id: 'codex-client' });
    const newIdToken = fakeJwt({
      exp: Math.floor(Date.now() / 1000) + 7200,
      aud: ['codex-client'],
      email: 'retry@example.test',
      'https://api.openai.com/auth': {
        chatgpt_account_id: 'acct-retry',
      },
    });
    writeCodexAuth(dir, {
      auth_mode: 'chatgpt',
      tokens: {
        access_token: oldAccess,
        refresh_token: oldRefresh,
        account_id: 'acct-retry',
      },
    });

    let responseCalls = 0;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === 'https://chatgpt.com/backend-api/codex/responses') {
        responseCalls += 1;
        expect(init?.headers).toMatchObject({
          Authorization: `Bearer ${responseCalls === 1 ? oldAccess : newAccess}`,
          'ChatGPT-Account-ID': 'acct-retry',
        });
        return new Response(responseCalls === 1 ? '{"error":{"message":"expired"}}' : '{"ok":true}', {
          status: responseCalls === 1 ? 401 : 200,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
        });
      }
      if (url === 'https://auth.openai.com/oauth/token') {
        expect(String(init?.body)).toContain('grant_type=refresh_token');
        expect(String(init?.body)).toContain(`refresh_token=${oldRefresh}`);
        return new Response(JSON.stringify({
          access_token: newAccess,
          refresh_token: 'new-refresh-token',
          id_token: newIdToken,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const result = await createService(dir).proxyResponses({
      model: 'openai/gpt-5.5',
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'hello' }] }],
    });
    const persisted = readCodexAuth(dir);

    expect(result).toMatchObject({
      status: 200,
      body: '{"ok":true}',
    });
    expect(responseCalls).toBe(2);
    expect(persisted.tokens.access_token).toBe(newAccess);
    expect(persisted.tokens.refresh_token).toBe('new-refresh-token');
    expect(result.body).not.toContain(oldAccess);
    expect(result.body).not.toContain(newAccess);
  });
});
