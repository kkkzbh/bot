import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, vi } from 'vitest';
import { apply, type Config } from '../../../../src/plugins/admin-api/index.js';
import {
  type ScheduledRestartHandle
} from '../../../../src/plugins/admin-api/server.js';
import { ModelConfigError } from '../../../../src/plugins/model-config/index.js';
import type { RedactedResolvedBinding } from '../../../../src/plugins/model-config/types.js';
import {
  type ContextPresetDefinitionV1
} from '../../../../src/plugins/shared/presets/schema.js';
import { createTemporaryDirectory } from '../../../support/temporary-directory.js';

vi.mock('koishi', async () => (await import('node:module')).createRequire(import.meta.url)('koishi'));


afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function createTempDir(): string {
  const dir = createTemporaryDirectory('qqbot-admin-api-');
  writeFileSync(join(dir, '.env.local'), 'QQ_VOICE_TTS_API_KEY=tts-secret-value\n', 'utf8');
  return dir;
}

const config: Config = {
  apiPath: '/api/admin/v1',
  allowedOrigins: ['https://admin.example.com'],
};

function createModelDraft() {
  return {
    connections: [{
      id: 'openai',
      displayName: 'OpenAI',
      adapter: 'openaiCompatible' as const,
      baseUrl: 'https://api.example.com/v1',
      auth: { kind: 'apiKey' as const, secretRef: 'connection:openai' },
      catalogDriver: 'openaiModels' as const,
    }],
    models: [{
      id: 'gpt-test',
      connectionId: 'openai',
      displayName: 'GPT Test',
      transportModel: 'gpt-test',
      contextSize: 128_000,
      requestMode: 'responses' as const,
      structuredOutputProtocol: 'native_responses_json_schema' as const,
      capabilities: {
        vision: true,
        tools: true,
        structuredOutput: true,
      },
      timeoutMs: 180_000,
      requestDefaults: {},
    }],
    bindings: [
      { workload: 'main.chat', mode: 'dedicated' as const, connectionId: 'openai', modelId: 'gpt-test' },
      { workload: 'agent.subagent.default', mode: 'inheritInvocation' as const },
      { workload: 'sticker.index', mode: 'disabled' as const },
      { workload: 'groupSummary.generate', mode: 'inheritMain' as const },
    ],
  };
}

function createScheduledRestartHandle(): ScheduledRestartHandle {
  const transientUnit = 'qqbot-koishi-service-restart-123';
  return {
    targetUnit: 'qqbot-koishi.service',
    transientUnit,
    serviceUnit: `${transientUnit}.service`,
    timerUnit: `${transientUnit}.timer`,
    scheduledAt: 123,
  };
}

function stubSuccessfulModelTransport(): void {
  vi.stubGlobal('fetch', vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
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
  }));
}

async function saveModelConfiguration(server: {
  put: { mock: { calls: any[][] } };
}): Promise<void> {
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
  await saveModels?.(request);
  expect(request.status, JSON.stringify(request.body)).toBe(200);
}

function createModelConfigService() {
  let draft = createModelDraft();
  let savedRevision = 2;
  const aggregate = () => ({
    schemaVersion: 4 as const,
    savedRevision,
    appliedRevision: 1,
    pending: true,
    pendingReason: 'saved_revision_not_applied' as const,
    updatedAt: '2026-07-25T00:00:00.000Z',
    ...structuredClone(draft),
    connections: draft.connections.map((connection) => ({
      ...structuredClone(connection),
      credentialState: 'configured' as const,
      hasSecret: true,
    })),
    liveBindings: [] as RedactedResolvedBinding[],
  });
  return {
    getAggregate: vi.fn(() => aggregate()),
    reserveApply: vi.fn(async (expectedRevision: number) => {
      if (expectedRevision !== savedRevision) {
        throw new ModelConfigError({
          code: 'revision_conflict',
          operation: 'apply',
          stage: 'compare',
          message: 'model config apply revision conflict',
          expectedRevision,
          actualRevision: savedRevision,
        });
      }
      return {
        savedRevision,
        appliedRevision: 1,
        release: vi.fn(async () => undefined),
      };
    }),
    put: vi.fn(async (input: { expectedRevision: number; draft: ReturnType<typeof createModelDraft> }) => {
      if (input.expectedRevision !== savedRevision) {
        throw new ModelConfigError({
          code: 'revision_conflict',
          operation: 'save',
          stage: 'compare',
          message: 'model config revision conflict',
          expectedRevision: input.expectedRevision,
          actualRevision: savedRevision,
        });
      }
      draft = structuredClone(input.draft);
      savedRevision += 1;
      return aggregate();
    }),
    getConnectionRuntime: vi.fn((connectionId: string) => {
      const connection = draft.connections.find((item) => item.id === connectionId);
      if (!connection) {
        throw new ModelConfigError({
          code: 'connection_not_found',
          operation: 'read',
          stage: 'lookup',
          message: `connection ${connectionId} not found`,
          connectionId,
        });
      }
      return {
        revision: savedRevision,
        connection: { ...structuredClone(connection), apiKey: 'runtime-secret' },
        models: structuredClone(draft.models.filter((model) => model.connectionId === connectionId)),
      };
    }),
  };
}

function createPromptFragmentPolicyService() {
  const states = new Map<string, {
    revision: number;
    config: {
      attachmentReferences: boolean;
      nativeCapabilities: boolean;
    };
  }>();
  const read = (contextPresetId: string) => {
    const state = states.get(contextPresetId);
    return {
      contextPresetId,
      revision: state?.revision ?? 0,
      source: state ? 'override' as const : 'default' as const,
      updatedAt: state ? '2026-07-29T00:00:00.000Z' : null,
      config: structuredClone(state?.config ?? {
        attachmentReferences: true,
        nativeCapabilities: true,
      }),
    };
  };
  return {
    get: vi.fn(async (contextPresetId: string) => read(contextPresetId)),
    put: vi.fn(async (
      contextPresetId: string,
      input: {
        expectedRevision: number;
        config: {
          attachmentReferences: boolean;
          nativeCapabilities: boolean;
        };
      },
    ) => {
      const current = read(contextPresetId);
      if (current.revision !== input.expectedRevision) {
        throw new Error('revision conflict');
      }
      states.set(contextPresetId, {
        revision: current.revision + 1,
        config: structuredClone(input.config),
      });
      return read(contextPresetId);
    }),
    reset: vi.fn(async (contextPresetId: string, expectedRevision: number) => {
      const current = read(contextPresetId);
      if (current.revision !== expectedRevision) {
        throw new Error('revision conflict');
      }
      states.delete(contextPresetId);
      return read(contextPresetId);
    }),
  };
}

function createOAuthBridge(authKind: 'codex_oauth' | 'oauth_device') {
  const status = {
    authKind,
    authStatus: 'ready' as const,
    accountLabel: 'test-account',
    authError: null,
    tokenExpiresAt: null,
    attempt: null,
  };
  return {
    getAdminStatus: vi.fn(async () => status),
    startLogin: vi.fn(async () => status),
    pollLogin: vi.fn(async () => status),
    logout: vi.fn(async () => ({ ...status, authStatus: 'unauthenticated' as const })),
    proxyModels: vi.fn(async () => ({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ data: [{ id: 'bridge-model', name: 'Bridge Model' }] }),
    })),
  };
}

function createRuntime(dir: string, extra: Record<string, unknown> = {}) {
  const server = {
    get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn(), options: vi.fn(), use: vi.fn(),
  };
  const database = {
    get: vi.fn(async () => []),
    eval: vi.fn(async () => 0),
    set: vi.fn(async () => undefined),
    create: vi.fn(async (_table: string, row: any) => ({ id: 1, ...row })),
    remove: vi.fn(async () => undefined),
    upsert: vi.fn(async () => undefined),
  };
  const modelConfig = createModelConfigService();
  const promptFragmentPolicy = createPromptFragmentPolicyService();
  const codexBridge = createOAuthBridge('codex_oauth');
  const copilotBridge = createOAuthBridge('oauth_device');
  const ctx = {
    baseDir: dir,
    server,
    database,
    model: { extend: vi.fn() },
    on: vi.fn(),
    setInterval: vi.fn(),
    any: () => ({ before: vi.fn() }),
    bots: {},
    chatluna: createChatLunaService(),
    qqbotPresets: createChatLunaService().preset,
    modelConfig,
    promptFragmentPolicy,
    codexBridge,
    copilotBridge,
    ...extra,
  };
  apply(ctx as any, config);
  return {
    ctx,
    server,
    database,
    preset: ctx.qqbotPresets,
    modelConfig: ctx.modelConfig,
    promptFragmentPolicy: ctx.promptFragmentPolicy,
    codexBridge: ctx.codexBridge,
    copilotBridge: ctx.copilotBridge,
  };
}

function createRolePresetDefinition(id = 'sakiko') {
  return {
    schemaVersion: 1 as const,
    id,
    displayName: id === 'sakiko' ? 'Sakiko' : id,
    messages: [{ role: 'system' as const, content: 'hello' }],
  };
}

function createContextPresetDefinition(
  id = 'sakiko',
  rolePresetId = id,
): ContextPresetDefinitionV1 {
  return {
    schemaVersion: 1 as const,
    id,
    displayName: id === 'sakiko' ? 'Sakiko' : id,
    aliases: id === 'sakiko' ? ['小祥'] : [],
    blocks: [
      { id: 'role', type: 'role' as const, rolePresetId },
      { id: 'input', type: 'currentInput' as const, inputFormat: null },
      {
        id: 'output',
        type: 'modelOutput' as const,
        maxOutputTokens: 1024,
        postHandler: null,
      },
    ],
  };
}

function createChatLunaService() {
  const contexts = new Map([['sakiko', createContextPresetDefinition()]]);
  const roles = new Map([['sakiko', createRolePresetDefinition()]]);
  const contextRevisions = new Map([['sakiko', 'revision-context-sakiko']]);
  const roleRevisions = new Map([['sakiko', 'revision-role-sakiko']]);
  let globalDefaultContextPresetId = 'sakiko';
  const missingPreset = (id: string) => Object.assign(
    new Error(`Preset does not exist: ${id}`),
    {
      name: 'PresetError',
      code: 'not_found',
      operation: 'load',
      stage: 'lookup',
      presetId: id,
      runtimeUnchanged: true,
    },
  );
  const compiledContext = (id: string) => {
    const definition = contexts.get(id);
    if (!definition) throw missingPreset(id);
    return {
      id,
      displayName: definition.displayName,
      aliases: definition.aliases,
      definition,
      source: 'runtime' as const,
      revision: contextRevisions.get(id) ?? `revision-context-${id}`,
    };
  };
  const compiledRole = (id: string) => {
    const definition = roles.get(id);
    if (!definition) throw missingPreset(id);
    return {
      id,
      displayName: definition.displayName,
      definition,
      messages: definition.messages,
      source: 'runtime' as const,
      revision: roleRevisions.get(id) ?? `revision-role-${id}`,
    };
  };
  const preset = {
    listContextPresets: vi.fn(() => ({
      value: [...contexts.keys()].map((id) => ({
        id,
        displayName: contexts.get(id)!.displayName,
        aliases: contexts.get(id)!.aliases,
        source: 'runtime' as const,
        hasOverride: false,
        revision: contextRevisions.get(id)!,
        isGlobalDefault: id === globalDefaultContextPresetId,
      })),
    })),
    getGlobalDefaultContextPresetId: vi.fn(() => ({ value: globalDefaultContextPresetId })),
    getContextPreset: vi.fn((id: string) => ({ value: compiledContext(id) })),
    getContextPresetDefinition: vi.fn((id: string) => {
      const definition = contexts.get(id);
      if (!definition) throw missingPreset(id);
      return structuredClone(definition);
    }),
    createContextPreset: vi.fn(async (definition: ReturnType<typeof createContextPresetDefinition>) => {
      contexts.set(definition.id, structuredClone(definition));
      contextRevisions.set(definition.id, `revision-context-${definition.id}`);
      return compiledContext(definition.id);
    }),
    updateContextPreset: vi.fn(async (
      id: string,
      definition: ReturnType<typeof createContextPresetDefinition>,
      _expectedRevision: string,
    ) => {
      contexts.set(id, structuredClone(definition));
      contextRevisions.set(id, `revision-context-${id}-updated`);
      return compiledContext(id);
    }),
    deleteContextPreset: vi.fn(async (id: string, _expectedRevision: string) => {
      contexts.delete(id);
      contextRevisions.delete(id);
    }),
    revertContextPreset: vi.fn(async (id: string, _expectedRevision: string) => compiledContext(id)),
    setGlobalDefaultContextPresetId: vi.fn(async (id: string) => {
      globalDefaultContextPresetId = id;
    }),
    listRolePresets: vi.fn(() => ({
      value: [...roles.keys()].map((id) => ({
        id,
        displayName: roles.get(id)!.displayName,
        source: 'runtime' as const,
        hasOverride: false,
        revision: roleRevisions.get(id)!,
        referenceCount: [...contexts.values()].filter((context) => context.blocks.some(
          (block) => block.type === 'role' && block.rolePresetId === id,
        )).length,
      })),
    })),
    getRolePreset: vi.fn((id: string) => ({ value: compiledRole(id) })),
    getRolePresetDefinition: vi.fn((id: string) => {
      const definition = roles.get(id);
      if (!definition) throw missingPreset(id);
      return structuredClone(definition);
    }),
    createRolePreset: vi.fn(async (definition: ReturnType<typeof createRolePresetDefinition>) => {
      roles.set(definition.id, structuredClone(definition));
      roleRevisions.set(definition.id, `revision-role-${definition.id}`);
      return compiledRole(definition.id);
    }),
    updateRolePreset: vi.fn(async (
      id: string,
      definition: ReturnType<typeof createRolePresetDefinition>,
      _expectedRevision: string,
    ) => {
      roles.set(id, structuredClone(definition));
      roleRevisions.set(id, `revision-role-${id}-updated`);
      return compiledRole(id);
    }),
    deleteRolePreset: vi.fn(async (id: string, _expectedRevision: string) => {
      roles.delete(id);
      roleRevisions.delete(id);
    }),
    revertRolePreset: vi.fn(async (id: string, _expectedRevision: string) => compiledRole(id)),
    previewContextPreset: vi.fn((definition: ReturnType<typeof createContextPresetDefinition>) => ({
      blocks: definition.blocks.map((block) => ({
        id: block.id,
        type: block.type,
        source: 'stored' as const,
        owner: block.type === 'role' ? 'role' as const : 'context' as const,
        locked: true,
        movable: false,
        enabled: true,
        staticTokens: block.type === 'role' ? 5 : null,
        budget: null,
        legalDropRange: null,
      })),
      inputBudgetTokens: null,
      outputBudgetTokens: definition.blocks.find(
        (block) => block.type === 'modelOutput',
      )?.maxOutputTokens ?? 1024,
    })),
  };
  return {
    preset,
    platform: {
      findModel: vi.fn(() => ({ value: { maxTokens: 128_000 } })),
    },
  };
}

function createKoaCtx(options: {
  body?: unknown;
  host?: string;
  origin?: string;
  authorization?: string;
  tailscaleLogin?: string | null;
  remoteAddress?: string;
  params?: Record<string, string>;
  query?: Record<string, string>;
  path?: string;
  method?: string;
} = {}) {
  return {
    status: 404,
    body: undefined as unknown,
    type: '',
    path: options.path ?? '/',
    method: options.method ?? 'GET',
    host: options.host ?? 'admin.example.com',
    params: options.params ?? {},
    query: options.query ?? {},
    req: { socket: { remoteAddress: options.remoteAddress ?? '127.0.0.1' } },
    request: { body: options.body },
    set: vi.fn(),
    get: vi.fn((name: string) => {
      if (name.toLowerCase() === 'origin') return options.origin ?? '';
      if (name.toLowerCase() === 'host') return options.host ?? 'admin.example.com';
      if (name.toLowerCase() === 'authorization') return options.authorization ?? '';
      if (name.toLowerCase() === 'tailscale-user-login') {
        return options.tailscaleLogin === null ? '' : options.tailscaleLogin ?? 'operator@example.com';
      }
      return '';
    }),
  };
}

export { config, createContextPresetDefinition, createKoaCtx, createModelDraft, createRolePresetDefinition, createRuntime, createScheduledRestartHandle, createTempDir, saveModelConfiguration, stubSuccessfulModelTransport };
