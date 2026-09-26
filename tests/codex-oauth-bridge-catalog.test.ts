import './codex-oauth-bridge-fixture.js';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  CodexReleaseMetadataProvider
} from '../src/plugins/codex-oauth/release-metadata.js';
import { CodexOAuthBridgeService, filterCodexModelCatalog } from '../src/plugins/codex-oauth/service.js';
import { TEST_CODEX_VERSION, createService, createTempDir, fakeJwt, writeCodexAuth } from './codex-oauth-bridge-fixture.js';

describe('codex oauth bridge helpers / catalog', () => {
  it('serves models from Codex catalog and proxies responses with stripped model ids', async () => {
    const dir = createTempDir();
    const accessToken = fakeJwt({ exp: Math.floor(Date.now() / 1000) + 3600, client_id: 'codex-client' });
    writeCodexAuth(dir, {
      auth_mode: 'chatgpt',
      tokens: {
        access_token: accessToken,
        refresh_token: 'refresh-token',
        account_id: 'acct-managed',
      },
    });

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === `https://chatgpt.com/backend-api/codex/models?client_version=${TEST_CODEX_VERSION}`) {
        expect(init).toMatchObject({ method: 'GET' });
        expect(init?.headers).toMatchObject({
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
          'ChatGPT-Account-ID': 'acct-managed',
          originator: 'codex_cli_rs',
          'User-Agent': `codex_cli_rs/${TEST_CODEX_VERSION}`,
          version: TEST_CODEX_VERSION,
        });
        return new Response(JSON.stringify({
          models: [
            { slug: 'gpt-5.5', display_name: 'GPT-5.5', visibility: 'list', supported_in_api: true },
            { slug: 'gpt-5.3-codex-spark', display_name: 'Spark', visibility: 'list', supported_in_api: false },
          ],
        }), { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
      }
      if (url === 'https://chatgpt.com/backend-api/codex/responses') {
        const body = JSON.parse(String(init?.body)) as Record<string, any>;
        expect(init).toMatchObject({ method: 'POST' });
        expect(init?.headers).toMatchObject({
          Authorization: `Bearer ${accessToken}`,
          'ChatGPT-Account-ID': 'acct-managed',
          originator: 'codex_cli_rs',
          'Content-Type': 'application/json',
          'User-Agent': `codex_cli_rs/${TEST_CODEX_VERSION}`,
          version: TEST_CODEX_VERSION,
        });
        expect(init?.headers).toEqual(expect.objectContaining({
          'session-id': expect.any(String),
          'thread-id': expect.any(String),
        }));
        expect(body).toMatchObject({
          model: 'gpt-5.5',
          input: [{ role: 'user', content: [{ type: 'input_text', text: 'hello' }] }],
          store: false,
          stream: true,
          prompt_cache_key: expect.any(String),
          client_metadata: {
            'x-codex-installation-id': expect.any(String),
            session_id: expect.any(String),
            thread_id: expect.any(String),
            turn_id: expect.any(String),
            'x-codex-window-id': 'qqbot-koishi-codex-bridge',
            'x-codex-turn-metadata': expect.any(String),
          },
        });
        expect(body).not.toHaveProperty('temperature');
        expect(body).not.toHaveProperty('top_p');
        expect(body).not.toHaveProperty('stop');
        expect(body).not.toHaveProperty('max_output_tokens');
        expect(body.client_metadata.thread_id).toBe((init?.headers as Record<string, string>)['thread-id']);
        expect(body.client_metadata.session_id).toBe((init?.headers as Record<string, string>)['session-id']);
        expect(JSON.parse(body.client_metadata['x-codex-turn-metadata'])).toMatchObject({
          installation_id: body.client_metadata['x-codex-installation-id'],
          session_id: body.client_metadata.session_id,
          thread_id: body.client_metadata.thread_id,
          turn_id: body.client_metadata.turn_id,
          window_id: 'qqbot-koishi-codex-bridge',
        });
        return new Response('{"ok":true}', {
          status: 200,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const service = createService(dir);
    const models = await service.proxyModels();
    expect(models.status).toBe(200);
    expect(JSON.parse(models.body)).toMatchObject({
      data: [
        {
          id: 'gpt-5.5',
          supported_endpoints: ['/v1/responses'],
          capabilities: { structured_outputs: false },
          qqbot: {
            requestMode: 'responses',
            structuredOutputProtocol: 'chat_reply_v1',
          },
        },
      ],
    });
    expect(models.body).not.toContain(accessToken);
    const cachedModels = await service.proxyModels();
    expect(cachedModels).toEqual(models);

    const result = await service.proxyResponses({
      model: 'openai/gpt-5.5',
      temperature: 0.8,
      top_p: 0.95,
      stop: ['END'],
      max_output_tokens: 512,
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'hello' }] }],
    });

    expect(result).toMatchObject({
      status: 200,
      body: '{"ok":true}',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('returns an explicit upstream error without static models when catalog synchronization fails', async () => {
    const dir = createTempDir();
    writeCodexAuth(dir, {
      auth_mode: 'chatgpt',
      tokens: {
        access_token: fakeJwt({ exp: Math.floor(Date.now() / 1000) + 3600 }),
        account_id: 'acct-managed',
      },
    });
    globalThis.fetch = vi.fn(async (url: string) => {
      expect(url).toBe(`https://chatgpt.com/backend-api/codex/models?client_version=${TEST_CODEX_VERSION}`);
      return new Response(JSON.stringify({
        error: {
          code: 'catalog_unavailable',
          message: 'catalog unavailable',
        },
      }), {
        status: 502,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const result = await createService(dir).proxyModels();

    expect(result.status).toBe(502);
    expect(JSON.parse(await new Response(result.body).text())).toEqual({
      error: {
        message: 'Codex 模型列表请求失败：HTTP 502 / catalog_unavailable / catalog unavailable',
        type: 'upstream_error',
        code: 'codex_model_catalog_unavailable',
      },
    });
    expect(result.body).not.toContain('"data"');
  });

  it('keys the five-minute model cache by confirmed clientVersion and invalidates it on release change', async () => {
    const dir = createTempDir();
    writeCodexAuth(dir, {
      auth_mode: 'chatgpt',
      tokens: {
        access_token: fakeJwt({ exp: Math.floor(Date.now() / 1000) + 3600 }),
        account_id: 'acct-managed',
      },
    });
    const releaseFetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        tag_name: 'rust-v0.145.0',
        draft: false,
        prerelease: false,
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', ETag: '"v145"' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        tag_name: 'rust-v0.146.0',
        draft: false,
        prerelease: false,
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', ETag: '"v146"' },
      }));
    const provider = new CodexReleaseMetadataProvider({
      stateDir: join(dir, '.runtime'),
      fetchFn: releaseFetch as typeof fetch,
    });
    const backendFetch = vi.fn(async (url: string) => {
      const version = new URL(url).searchParams.get('client_version');
      return new Response(JSON.stringify({
        models: [{
          slug: `model-${version}`,
          display_name: `Model ${version}`,
          visibility: 'list',
          supported_in_api: true,
        }],
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', ETag: `"models-${version}"` },
      });
    });
    globalThis.fetch = backendFetch as typeof fetch;
    const service = new CodexOAuthBridgeService({
      rootDir: dir,
      envFiles: {
        mode: 'single',
        baseFilePath: join(dir, '.env.local'),
        overrideFilePath: null,
        editTarget: join(dir, '.env.local'),
      },
      releaseMetadataProvider: provider,
    });

    await service.refreshReleaseMetadata({ force: true });
    const first = await service.proxyModels({ forceRefresh: true });
    const cached = await service.proxyModels();
    await service.refreshReleaseMetadata({ force: true });
    const upgraded = await service.proxyModels({ forceRefresh: true });

    expect(JSON.parse(first.body).data[0].id).toBe('model-0.145.0');
    expect(cached.body).toBe(first.body);
    expect(JSON.parse(upgraded.body).data[0].id).toBe('model-0.146.0');
    expect(backendFetch.mock.calls.map(([url]) => new URL(url).searchParams.get('client_version'))).toEqual([
      '0.145.0',
      '0.146.0',
    ]);
  });
});

describe('Codex visible catalog', () => {


  it('filters Codex catalog to visible API-supported model slugs', () => {
    expect(filterCodexModelCatalog({
      models: [
        { slug: 'gpt-5.5', display_name: 'GPT-5.5', visibility: 'list', supported_in_api: true },
        { slug: 'gpt-5.3-codex-spark', display_name: 'Spark', visibility: 'list', supported_in_api: false },
        { slug: 'codex-auto-review', display_name: 'Auto Review', visibility: 'hide', supported_in_api: true },
        { slug: 'openai/bad', display_name: 'Bad', visibility: 'list', supported_in_api: true },
        { slug: 'gpt-5.5', display_name: 'duplicate', visibility: 'list', supported_in_api: true },
        { id: 'gpt-5.4-mini', name: 'GPT-5.4-Mini', visibility: 'list', supported_in_api: true },
      ],
    })).toEqual([
      { modelId: 'gpt-5.5', label: 'GPT-5.5' },
      { modelId: 'gpt-5.4-mini', label: 'GPT-5.4-Mini' },
    ]);
  });


  it('preserves the provider reasoning levels for each visible model', () => {
    expect(filterCodexModelCatalog({
      models: [{
        slug: 'gpt-5.6-luna', visibility: 'list', supported_in_api: true,
        supported_reasoning_levels: [{ effort: 'low' }, { effort: 'max' }],
      }]
    })).toEqual([{ modelId: 'gpt-5.6-luna', label: 'gpt-5.6-luna', reasoningEfforts: ['low', 'max'] }]);
  });
});
