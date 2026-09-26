import './admin-api-fixture.js';
import { describe, expect, it } from 'vitest';
import {
  ContextPresetCompileError
} from '../src/plugins/shared/presets/schema.js';
import { createContextPresetDefinition, createKoaCtx, createRolePresetDefinition, createRuntime, createTempDir } from './admin-api-fixture.js';

describe('admin API plugin / presets', () => {
  it('delegates independent context and role CRUD, preview, and default mutations', async () => {
    const { server, preset } = createRuntime(createTempDir());
    const roleDefinition = createRolePresetDefinition('new-role');
    const contextDefinition = createContextPresetDefinition('new-context', 'new-role');

    const createRole = server.post.mock.calls.find(
      (call) => call[0] === '/api/admin/v1/role-presets',
    )?.[1];
    const createRoleCtx = createKoaCtx({
      origin: 'https://admin.example.com',
      body: { rolePreset: roleDefinition },
    });
    await createRole(createRoleCtx);
    expect(createRoleCtx.status).toBe(200);
    expect(preset.createRolePreset).toHaveBeenCalledWith(roleDefinition);
    expect(createRoleCtx.body).toMatchObject({
      rolePreset: { id: 'new-role' },
      revision: 'revision-role-new-role',
      referenceCount: 0,
    });

    const createContext = server.post.mock.calls.find(
      (call) => call[0] === '/api/admin/v1/context-presets',
    )?.[1];
    const createContextCtx = createKoaCtx({
      origin: 'https://admin.example.com',
      body: { contextPreset: contextDefinition },
    });
    await createContext(createContextCtx);
    expect(createContextCtx.status).toBe(200);
    expect(preset.createContextPreset).toHaveBeenCalledWith(contextDefinition);
    expect(createContextCtx.body).toMatchObject({
      contextPreset: { id: 'new-context' },
      revision: 'revision-context-new-context',
    });

    const preview = server.post.mock.calls.find(
      (call) => call[0] === '/api/admin/v1/context-presets/preview',
    )?.[1];
    const previewCtx = createKoaCtx({
      body: { contextPreset: contextDefinition, inputTokenLimit: 8192 },
    });
    await preview(previewCtx);
    const previewBody = previewCtx.body as {
      outputBudgetTokens: number;
      blocks: unknown[];
    };
    expect(previewBody).toMatchObject({ outputBudgetTokens: 1024 });
    expect(previewBody.blocks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'role', owner: 'role' }),
    ]));
    expect(preset.previewContextPreset).toHaveBeenCalledWith(
      contextDefinition,
      {
        inputTokenLimit: 8192,
        runtimeBlocks: ['qqbotFragments', 'toolDefinitions'],
      },
    );

    const updateRole = server.put.mock.calls.find(
      (call) => call[0] === '/api/admin/v1/role-presets/:id',
    )?.[1];
    const updateRoleCtx = createKoaCtx({
      origin: 'https://admin.example.com',
      params: { id: 'new-role' },
      body: {
        rolePreset: { ...roleDefinition, displayName: 'Updated role' },
        expectedRevision: 'revision-role-new-role',
      },
    });
    await updateRole(updateRoleCtx);
    expect(preset.updateRolePreset).toHaveBeenCalledWith(
      'new-role',
      expect.objectContaining({ displayName: 'Updated role' }),
      'revision-role-new-role',
    );

    const setDefault = server.put.mock.calls.find(
      (call) => call[0] === '/api/admin/v1/context-presets/default',
    )?.[1];
    const defaultCtx = createKoaCtx({
      origin: 'https://admin.example.com',
      body: { id: 'new-context' },
    });
    await setDefault(defaultCtx);
    expect(defaultCtx.body).toEqual({
      globalDefaultContextPresetId: 'new-context',
    });
    expect(preset.setGlobalDefaultContextPresetId).toHaveBeenCalledWith('new-context');

    const removeContext = server.delete.mock.calls.find(
      (call) => call[0] === '/api/admin/v1/context-presets/:id',
    )?.[1];
    const removeContextCtx = createKoaCtx({
      origin: 'https://admin.example.com',
      params: { id: 'new-context' },
      query: { expectedRevision: 'revision-context-new-context' },
    });
    await removeContext(removeContextCtx);
    expect(removeContextCtx.status).toBe(204);
    expect(preset.deleteContextPreset).toHaveBeenCalledWith(
      'new-context',
      'revision-context-new-context',
    );

    const removeRole = server.delete.mock.calls.find(
      (call) => call[0] === '/api/admin/v1/role-presets/:id',
    )?.[1];
    const removeRoleCtx = createKoaCtx({
      origin: 'https://admin.example.com',
      params: { id: 'new-role' },
      query: { expectedRevision: 'revision-role-new-role-updated' },
    });
    await removeRole(removeRoleCtx);
    expect(removeRoleCtx.status).toBe(204);
    expect(preset.deleteRolePreset).toHaveBeenCalledWith(
      'new-role',
      'revision-role-new-role-updated',
    );
  });

  it('maps PresetError details without returning the underlying secret cause', async () => {
    const { server, preset } = createRuntime(createTempDir());
    const cause = Object.assign(new Error('Bearer upstream-secret'), {
      status: 409,
      code: 'revision_conflict',
      authorization: 'Bearer upstream-secret',
    });
    preset.updateContextPreset.mockRejectedValueOnce(Object.assign(
      new Error('Preset revision is stale.', { cause }),
      {
        name: 'PresetError',
        code: 'conflict',
        operation: 'update',
        stage: 'revision_check',
        presetId: 'sakiko',
        filePath: '/opt/qqbot/data/chathub/context-presets/sakiko.yml',
        runtimeUnchanged: true,
      },
    ));
    const update = server.put.mock.calls.find(
      (call) => call[0] === '/api/admin/v1/context-presets/:id',
    )?.[1];
    const request = createKoaCtx({
      origin: 'https://admin.example.com',
      params: { id: 'sakiko' },
      body: {
        contextPreset: createContextPresetDefinition(),
        expectedRevision: 'stale-revision',
      },
    });

    await update(request);

    expect(request.status).toBe(409);
    expect(request.body).toMatchObject({
      error: {
        code: 'conflict',
        details: {
          presetErrorCode: 'conflict',
          operation: 'update',
          stage: 'revision_check',
          presetId: 'sakiko',
          filePath: '/opt/qqbot/data/chathub/context-presets/sakiko.yml',
          runtimeUnchanged: true,
          upstreamStatus: 409,
          providerCode: 'revision_conflict',
        },
      },
    });
    expect(JSON.stringify(request.body)).not.toContain('upstream-secret');
  });

  it('returns role reference ids on typed delete conflicts', async () => {
    const { server, preset } = createRuntime(createTempDir());
    preset.deleteRolePreset.mockRejectedValueOnce(Object.assign(
      new Error('Role preset is referenced.'),
      {
        name: 'PresetError',
        code: 'conflict',
        operation: 'delete',
        stage: 'references',
        presetId: 'sakiko',
        referenceIds: ['sakiko', 'other-context'],
        runtimeUnchanged: true,
      },
    ));
    const removeRole = server.delete.mock.calls.find(
      (call) => call[0] === '/api/admin/v1/role-presets/:id',
    )?.[1];
    const request = createKoaCtx({
      origin: 'https://admin.example.com',
      params: { id: 'sakiko' },
      query: { expectedRevision: 'revision-role-sakiko' },
    });

    await removeRole(request);

    expect(request.status).toBe(409);
    expect(request.body).toMatchObject({
      error: {
        code: 'conflict',
        details: {
          presetErrorCode: 'conflict',
          operation: 'delete',
          stage: 'references',
          presetId: 'sakiko',
          referenceIds: ['sakiko', 'other-context'],
          runtimeUnchanged: true,
        },
      },
    });
  });

  it('maps context preview compile failures to typed draft errors', async () => {
    const { server, preset } = createRuntime(createTempDir());
    preset.previewContextPreset.mockImplementationOnce(() => {
      throw new ContextPresetCompileError(
        'invalid_schema',
        'schema',
        'Lore block placement is invalid.',
        'lore-one',
      );
    });
    const preview = server.post.mock.calls.find(
      (call) => call[0] === '/api/admin/v1/context-presets/preview',
    )?.[1];
    const draft = createContextPresetDefinition();
    draft.blocks.splice(1, 0, {
      id: 'lore-one',
      type: 'lore',
      enabled: true,
      budgetPriority: 300,
      maxTokens: 128,
      prompt: null,
      defaults: {},
      entries: [],
    });
    const request = createKoaCtx({
      body: { contextPreset: draft },
    });

    await preview(request);

    expect(preset.previewContextPreset).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'sakiko' }),
      expect.objectContaining({
        runtimeBlocks: ['qqbotFragments', 'toolDefinitions'],
      }),
    );
    expect(request.status).toBe(400);
    expect(request.body).toMatchObject({
      error: {
        code: 'bad_request',
        details: {
          contextCompileErrorCode: 'invalid_schema',
          stage: 'schema',
          blockId: 'lore-one',
          limit: null,
        },
      },
    });
  });
});
