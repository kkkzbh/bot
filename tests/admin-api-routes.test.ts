import './admin-api-fixture.js';
import { describe, expect, it, vi } from 'vitest';
import { createKoaCtx, createRuntime, createTempDir } from './admin-api-fixture.js';

describe('admin API plugin / routes', () => {
  it('registers domain HTTP routes and no console IPC', () => {
    const { server } = createRuntime(createTempDir());
    const getPaths = server.get.mock.calls.map((call) => call[0]);
    const postPaths = server.post.mock.calls.map((call) => call[0]);
    const putPaths = server.put.mock.calls.map((call) => call[0]);
    const patchPaths = server.patch.mock.calls.map((call) => call[0]);
    expect(getPaths).toContain('/api/admin/v1/overview');
    expect(getPaths).toContain('/api/admin/v1/events');
    expect(getPaths).toContain('/api/admin/v1/events/summary');
    expect(getPaths).toContain('/api/admin/v1/events/:id');
    expect(getPaths).toContain('/api/admin/v1/models');
    expect(getPaths).toContain('/api/admin/v1/agent/tools/policy');
    expect(getPaths).toContain('/api/admin/v1/context-presets');
    expect(getPaths).toContain('/api/admin/v1/context-presets/:id');
    expect(getPaths).toContain('/api/admin/v1/context-presets/:id/qqbot-fragments');
    expect(getPaths).toContain('/api/admin/v1/role-presets');
    expect(getPaths).toContain('/api/admin/v1/role-presets/:id');
    expect(getPaths).toContain('/api/admin/v1/model-context/targets');
    expect(getPaths).toContain('/api/admin/v1/model-context/snapshots/:conversationId');
    expect(getPaths).not.toContain('/policies');
    expect(getPaths).not.toContain('/api/admin/v1/session');
    expect(postPaths).not.toContain('/api/admin/v1/session');
    expect(postPaths).not.toContain('/api/admin/v1/conversations/clear');
    expect(server.delete.mock.calls.map((call) => call[0])).not.toContain('/api/admin/v1/session');
    expect(server.delete.mock.calls.map((call) => call[0])).not.toContain('/api/admin/v1/conversations');
    expect(postPaths).toContain('/api/admin/v1/events/acknowledge-all');
    expect(postPaths).toContain('/api/admin/v1/events/:id/action');
    expect(postPaths).toContain('/api/admin/v1/apply/restart');
    expect(postPaths).not.toContain('/api/admin/v1/models/apply');
    expect(postPaths).toContain('/api/admin/v1/models/maintenance/sticker-index');
    expect(postPaths).toContain('/api/admin/v1/models/connections/:id/probe');
    expect(postPaths).toContain('/api/admin/v1/models/connections/:id/catalog');
    expect(postPaths).toContain('/api/admin/v1/models/connections/:id/oauth/start');
    expect(postPaths).toContain('/api/admin/v1/models/connections/:id/oauth/poll');
    expect(postPaths).toContain('/api/admin/v1/models/connections/:id/oauth/logout');
    expect(postPaths).toContain('/api/admin/v1/context-presets');
    expect(postPaths).toContain('/api/admin/v1/context-presets/preview');
    expect(postPaths).toContain('/api/admin/v1/role-presets');
    expect(putPaths).toContain('/api/admin/v1/models');
    expect(putPaths).toContain('/api/admin/v1/context-presets/:id/qqbot-fragments');
    expect(patchPaths).toContain('/api/admin/v1/agent/tools/policy');
    expect(patchPaths).not.toContain('/api/admin/v1/policies/tools');
    expect(postPaths).toContain('/api/admin/v1/tts/sample');
    expect(postPaths).toContain('/api/internal/copilot/v1/responses');
    expect(server.use).not.toHaveBeenCalled();
    expect(getPaths).not.toContain('/api/admin/v1/model-context/blueprint');
    expect(getPaths).not.toContain('/api/admin/v1/models/runtime');
    expect(postPaths).not.toContain('/api/admin/v1/models/:provider/list');
  });

  it('owns scoped tool policy under Agent without exposing conversation targets', async () => {
    const savedOverrides = [{
      id: 1,
      toolName: 'bash',
      routeProfile: 'agent' as const,
      scopeKind: 'group' as const,
      scopeId: 'group:100',
      enabled: 0,
      updatedAt: 10,
    }];
    const toolPolicy = {
      getToolPolicyState: vi.fn(async () => ({
        routeProfiles: ['agent' as const, 'automation' as const],
        catalog: [],
        routeProfileInfo: [],
        defaultScopes: [],
        scopes: [],
        overrides: savedOverrides,
        conversationTargets: [{ roomId: 7, conversationId: 'private-conversation' }],
      })),
      saveToolOverrides: vi.fn(async () => savedOverrides),
    };
    const { server } = createRuntime(createTempDir(), { toolPolicy });
    const readPolicy = server.get.mock.calls.find(
      (call) => call[0] === '/api/admin/v1/agent/tools/policy',
    )?.[1];
    const savePolicy = server.patch.mock.calls.find(
      (call) => call[0] === '/api/admin/v1/agent/tools/policy',
    )?.[1];

    const read = createKoaCtx();
    await readPolicy(read);
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({
      routeProfiles: ['agent', 'automation'],
      overrides: savedOverrides,
    });
    expect(read.body).not.toHaveProperty('conversationTargets');

    const input = {
      overrides: [{
        toolName: 'bash',
        routeProfile: 'agent',
        scopeKind: 'group',
        scopeId: 'group:100',
        enabled: false,
      }],
    };
    const save = createKoaCtx({ method: 'PATCH', origin: 'https://admin.example.com', body: input });
    await savePolicy(save);
    expect(save.status).toBe(200);
    expect(toolPolicy.saveToolOverrides).toHaveBeenCalledWith(input.overrides);
  });

  it('reads, updates and resets QQBot fragment policy for an existing context preset', async () => {
    const { server, promptFragmentPolicy } = createRuntime(createTempDir());
    const getPolicy = server.get.mock.calls.find(
      (call) => call[0] === '/api/admin/v1/context-presets/:id/qqbot-fragments',
    )?.[1];
    const putPolicy = server.put.mock.calls.find(
      (call) => call[0] === '/api/admin/v1/context-presets/:id/qqbot-fragments',
    )?.[1];
    const resetPolicy = server.delete.mock.calls.find(
      (call) => call[0] === '/api/admin/v1/context-presets/:id/qqbot-fragments',
    )?.[1];

    const readRequest = createKoaCtx({ params: { id: 'sakiko' } });
    await getPolicy(readRequest);
    expect(readRequest.status).toBe(200);
    expect(readRequest.body).toMatchObject({
      contextPresetId: 'sakiko',
      revision: 0,
      source: 'default',
      config: {
        attachmentReferences: true,
        nativeCapabilities: true,
      },
    });

    const updateRequest = createKoaCtx({
      origin: 'https://admin.example.com',
      params: { id: 'sakiko' },
      body: {
        expectedRevision: 0,
        config: {
          attachmentReferences: true,
          nativeCapabilities: false,
        },
      },
    });
    await putPolicy(updateRequest);
    expect(updateRequest.status).toBe(200);
    expect(updateRequest.body).toMatchObject({
      revision: 1,
      source: 'override',
      config: {
        attachmentReferences: true,
        nativeCapabilities: false,
      },
    });

    const resetRequest = createKoaCtx({
      origin: 'https://admin.example.com',
      params: { id: 'sakiko' },
      query: { expectedRevision: '1' },
    });
    await resetPolicy(resetRequest);
    expect(resetRequest.status).toBe(200);
    expect(resetRequest.body).toMatchObject({
      revision: 0,
      source: 'default',
    });
    expect(promptFragmentPolicy.put).toHaveBeenCalledTimes(1);
    expect(promptFragmentPolicy.reset).toHaveBeenCalledWith('sakiko', 1);
  });

  it('requires an authenticated transport, an allowed Host, and mutation Origin', async () => {
    const { server } = createRuntime(createTempDir());
    const readModels = server.get.mock.calls.find(
      (call) => call[0] === '/api/admin/v1/models',
    )?.[1];
    const patchTts = server.patch.mock.calls.find(
      (call) => call[0] === '/api/admin/v1/tts',
    )?.[1];

    const badHost = createKoaCtx({ host: 'public.example.com' });
    await readModels(badHost);
    expect(badHost.status).toBe(421);

    const missingTailnetIdentity = createKoaCtx({ tailscaleLogin: null });
    await readModels(missingTailnetIdentity);
    expect(missingTailnetIdentity.status).toBe(401);
    expect(missingTailnetIdentity.body).toMatchObject({
      error: { code: 'unauthorized' },
    });

    const nonLoopbackTransport = createKoaCtx({ remoteAddress: '192.0.2.40' });
    await readModels(nonLoopbackTransport);
    expect(nonLoopbackTransport.status).toBe(401);

    const badOrigin = createKoaCtx({
      origin: 'https://evil.example.com',
      body: { botChanges: [{ key: 'QQ_VOICE_TTS_BASE_URL', value: 'http://tts.example.test' }] },
    });
    await patchTts(badOrigin);
    expect(badOrigin.status).toBe(403);

    const good = createKoaCtx();
    await readModels(good);
    expect(good.status).toBe(200);
  });
});
