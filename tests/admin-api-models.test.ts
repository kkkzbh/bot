import './admin-api-fixture.js';
import { describe, expect, it, vi } from 'vitest';
import { createKoaCtx, createModelDraft, createRuntime, createTempDir } from './admin-api-fixture.js';

describe('admin API plugin / models', () => {
  it('returns the redacted aggregate model configuration and live binding state', async () => {
    const { server } = createRuntime(createTempDir());
    const readModels = server.get.mock.calls.find(
      (call) => call[0] === '/api/admin/v1/models',
    )?.[1];
    const request = createKoaCtx({
    });

    await readModels(request);

    expect(request.status).toBe(200);
    expect(request.body).toMatchObject({
      schemaVersion: 4,
      savedRevision: 2,
      appliedRevision: 1,
      pending: true,
      pendingReason: 'saved_revision_not_applied',
      connections: [expect.objectContaining({
        id: 'openai',
        credentialState: 'configured',
        hasSecret: true,
      })],
      models: [expect.objectContaining({ id: 'gpt-test', transportModel: 'gpt-test' })],
      bindings: expect.arrayContaining([
        expect.objectContaining({ workload: 'main.chat', mode: 'dedicated' }),
      ]),
      connectionStates: [expect.objectContaining({ connectionId: 'openai', status: 'ready' })],
    });
    expect(JSON.stringify(request.body)).not.toContain('runtime-secret');
  });

  it('saves one aggregate draft with CAS and returns a typed revision conflict', async () => {
    const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify('tools' in body
        ? {
          output: [{
            type: 'function_call',
            name: 'qqbot_capability_probe',
            arguments: '{"marker":"ok"}',
          }],
        }
        : {
          output: [{
            content: [{ type: 'output_text', text: '{"ok":true}' }],
          }],
        }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const { server, modelConfig } = createRuntime(createTempDir());
    const saveModels = server.put.mock.calls.find(
      (call) => call[0] === '/api/admin/v1/models',
    )?.[1];
    const request = createKoaCtx({
      origin: 'https://admin.example.com',
      body: {
        expectedRevision: 2,
        draft: createModelDraft(),
        secretOperations: [{ connectionId: 'openai', operation: 'retain' }],
      },
    });

    await saveModels(request);

    expect(request.status).toBe(200);
    expect(request.body).toMatchObject({ savedRevision: 3, appliedRevision: 1, pending: true });
    expect(modelConfig.put).toHaveBeenCalledWith({
      expectedRevision: 2,
      draft: createModelDraft(),
      secretOperations: [{ connectionId: 'openai', operation: 'retain' }],
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const stale = createKoaCtx({
      origin: 'https://admin.example.com',
      body: {
        expectedRevision: 2,
        draft: createModelDraft(),
        secretOperations: [{ connectionId: 'openai', operation: 'retain' }],
      },
    });
    await saveModels(stale);
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({
      error: {
        code: 'conflict',
        details: {
          modelConfigErrorCode: 'revision_conflict',
          operation: 'save',
          stage: 'compare',
          expectedRevision: 2,
          actualRevision: 3,
        },
      },
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rejects a declared model capability when the provider fails the semantic probe', async () => {
    const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify('tools' in body
        ? {
          output: [{
            type: 'function_call',
            name: 'qqbot_capability_probe',
            arguments: '{"marker":"ok"}',
          }],
        }
        : {
          output: [{
            content: [{ type: 'output_text', text: '{"ok":false}' }],
          }],
        }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const { server, modelConfig } = createRuntime(createTempDir());
    const saveModels = server.put.mock.calls.find(
      (call) => call[0] === '/api/admin/v1/models',
    )?.[1];
    const request = createKoaCtx({
      origin: 'https://admin.example.com',
      body: {
        expectedRevision: 2,
        draft: createModelDraft(),
        secretOperations: [{ connectionId: 'openai', operation: 'retain' }],
      },
    });

    await saveModels(request);

    expect(request.status).toBe(400);
    expect(request.body).toMatchObject({
      error: {
        code: 'bad_request',
        details: {
          modelConfigErrorCode: 'binding_invalid',
          operation: 'save',
          stage: 'validate',
          connectionId: 'openai',
          modelId: 'gpt-test',
          workload: 'main.chat',
          providerCode: 'capability_probe_failed',
        },
      },
    });
    expect(JSON.stringify(request.body)).not.toContain('runtime-secret');
    expect(modelConfig.put).not.toHaveBeenCalled();
  });

  it('probes catalogs with runtime credentials and filters upstream errors', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        data: [{ id: 'gpt-test', name: 'GPT Test' }],
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        error: { code: 'invalid_api_key', message: 'Bearer runtime-secret' },
      }), { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);
    const { server } = createRuntime(createTempDir());
    const catalog = server.post.mock.calls.find(
      (call) => call[0] === '/api/admin/v1/models/connections/:id/catalog',
    )?.[1];
    const request = createKoaCtx({
      origin: 'https://admin.example.com',
      params: { id: 'openai' },
      body: {},
    });

    await catalog(request);

    expect(request.status).toBe(200);
    expect(request.body).toMatchObject({
      connectionId: 'openai',
      models: [{ transportModel: 'gpt-test', displayName: 'GPT Test' }],
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.example.com/v1/models',
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer runtime-secret' }),
      }),
    );
    expect(JSON.stringify(request.body)).not.toContain('runtime-secret');

    const rejected = createKoaCtx({
      origin: 'https://admin.example.com',
      params: { id: 'openai' },
      body: {},
    });
    await catalog(rejected);
    expect(rejected.status).toBe(502);
    expect(rejected.body).toMatchObject({
      error: {
        code: 'upstream_error',
        details: {
          operation: 'catalog',
          stage: 'transport',
          connectionId: 'openai',
          upstreamStatus: 401,
          providerCode: 'invalid_api_key',
        },
      },
    });
    expect(JSON.stringify(rejected.body)).not.toContain('runtime-secret');
  });

  it('runs sticker indexing through the unified models maintenance API', async () => {
    const runIndex = vi.fn(async () => ({
      generatedAt: '2026-07-26T12:00:00.000Z',
      model: 'qqbot-openai/gpt-test',
      indexed: 3,
      reused: 7,
      total: 10,
    }));
    const { server } = createRuntime(createTempDir(), {
      stickerMaintenance: { runIndex },
    });
    const runStickerIndex = server.post.mock.calls.find(
      (call) => call[0] === '/api/admin/v1/models/maintenance/sticker-index',
    )?.[1];
    const request = createKoaCtx({
      origin: 'https://admin.example.com',
      body: {},
    });

    await runStickerIndex(request);

    expect(request.status).toBe(200);
    expect(runIndex).toHaveBeenCalledOnce();
    expect(request.body).toEqual({
      generatedAt: '2026-07-26T12:00:00.000Z',
      model: 'qqbot-openai/gpt-test',
      indexed: 3,
      reused: 7,
      total: 10,
    });
  });
});
