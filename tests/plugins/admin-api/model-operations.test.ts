import { describe, expect, it, vi } from 'vitest';
import type { CodexOAuthBridgeService } from '../../../src/codex-oauth/index.js';
import type { CopilotOAuthBridgeService } from '../../../src/copilot-oauth/index.js';
import type {
  ModelConfigAggregate,
  ModelConfigService,
} from '../../../src/model-config/index.js';
import { ModelConnectionOperations } from '../../../src/plugins/admin-api/model-operations.js';
import { AdminHttpError } from '../../../src/shared/internal-access-policy.js';

const connection = {
  id: 'openai',
  displayName: 'OpenAI',
  adapter: 'openaiCompatible' as const,
  baseUrl: 'https://api.example.com/v1',
  auth: { kind: 'apiKey' as const, secretRef: 'connection:openai' },
  catalogDriver: 'openaiModels' as const,
};

const model = {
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
};

function bridge(status: 'ready' | 'error' = 'ready') {
  const adminStatus = {
    authKind: 'oauth_device' as const,
    authStatus: status,
    accountLabel: null,
    authError: status === 'error' ? 'token=oauth-secret' : null,
    tokenExpiresAt: null,
    attempt: status === 'error'
      ? {
          attemptId: 'attempt-1',
          userCode: 'ABCD-EFGH',
          verificationUri: 'https://example.com/device',
          expiresAt: Date.now() + 60_000,
          intervalSec: 5,
          nextPollAt: Date.now(),
          state: 'failed' as const,
          error: 'Bearer oauth-secret',
        }
      : null,
  };
  return {
    getAdminStatus: vi.fn(async () => adminStatus),
    startLogin: vi.fn(async () => adminStatus),
    pollLogin: vi.fn(async () => adminStatus),
    logout: vi.fn(async () => adminStatus),
    proxyModels: vi.fn(async () => ({
      status: 200,
      headers: {},
      body: JSON.stringify({
        data: [{
          id: 'bridge-model',
          qqbot: {
            requestMode: 'responses',
            structuredOutputProtocol: 'chat_reply_v1',
          },
        }],
      }),
    })),
  };
}

function modelConfig() {
  return {
    getConnectionRuntime: vi.fn(() => ({
      revision: 2,
      connection: { ...connection, apiKey: 'runtime-secret' },
      models: [model],
    })),
  } as unknown as ModelConfigService;
}

describe('admin model connection operations', () => {
  it('uses runtime credentials for catalog requests without returning them', async () => {
    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.headers).toMatchObject({
        Authorization: 'Bearer runtime-secret',
        Accept: 'application/json',
      });
      return new Response(JSON.stringify({
        data: [{ id: 'gpt-test', name: 'GPT Test' }],
      }), { status: 200 });
    });
    const operations = new ModelConnectionOperations({
      modelConfig: modelConfig(),
      codexBridge: bridge() as unknown as CodexOAuthBridgeService,
      copilotBridge: bridge() as unknown as CopilotOAuthBridgeService,
      fetchFn: fetchFn as typeof fetch,
      now: () => new Date('2026-07-26T12:00:00.000Z'),
    });

    const result = await operations.catalog('openai');

    expect(result).toEqual({
      connectionId: 'openai',
      fetchedAt: '2026-07-26T12:00:00.000Z',
      models: [{
        transportModel: 'gpt-test',
        displayName: 'GPT Test',
        requestMode: null,
        structuredOutputProtocol: null,
        metadataTags: [],
      }],
    });
    expect(JSON.stringify(result)).not.toContain('runtime-secret');
  });

  it('reads gateway model metadata such as magpie labels, image input and reasoning levels', async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({
      data: [{
        id: 'workbuddy-ai/gpt-6-sol',
        display_name: 'GPT-6-Sol',
        magpie_label: 'GPT-6-Sol · WorkBuddy AI',
        modalities: { input: ['text', 'image'], output: ['text'] },
        supported_reasoning_levels: [{ effort: 'low' }, { effort: 'turbo' }, { effort: 'xhigh' }],
      }, {
        id: 'cursor/auto',
        display_name: 'Auto',
        modalities: { input: ['text'] },
        supported_reasoning_levels: [],
      }],
    }), { status: 200 }));
    const operations = new ModelConnectionOperations({
      modelConfig: modelConfig(),
      codexBridge: bridge() as unknown as CodexOAuthBridgeService,
      copilotBridge: bridge() as unknown as CopilotOAuthBridgeService,
      fetchFn: fetchFn as typeof fetch,
      now: () => new Date('2026-07-26T12:00:00.000Z'),
    });

    const result = await operations.catalog('openai');

    expect(result.models).toEqual([{
      reasoningEfforts: ['low', 'xhigh'],
      transportModel: 'workbuddy-ai/gpt-6-sol',
      displayName: 'GPT-6-Sol · WorkBuddy AI',
      requestMode: null,
      structuredOutputProtocol: null,
      metadataTags: ['vision'],
    }, {
      transportModel: 'cursor/auto',
      displayName: 'Auto',
      requestMode: null,
      structuredOutputProtocol: null,
      metadataTags: [],
    }]);
  });

  it('rejects unsupported Codex reasoning before any paid capability probe', async () => {
    const codex = bridge();
    codex.proxyModels.mockResolvedValueOnce({ status: 200, headers: {}, body: JSON.stringify({ data: [{
      id: 'gpt-5.6-luna', qqbot: { reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
    }] }) });
    const fetchFn = vi.fn();
    const operations = new ModelConnectionOperations({ modelConfig: modelConfig(),
      codexBridge: codex as unknown as CodexOAuthBridgeService,
      copilotBridge: bridge() as unknown as CopilotOAuthBridgeService, fetchFn });
    await expect(operations.verifyBindings({ expectedRevision: 1, secretOperations: [], draft: {
      connections: [{ ...connection, adapter: 'codexBridge', catalogDriver: 'codexBridge' }],
      models: [{ ...model, transportModel: 'openai/gpt-5.6-luna', requestDefaults: { reasoningEffort: 'minimal' } }],
      bindings: [{ workload: 'main.chat', mode: 'dedicated', connectionId: 'openai', modelId: model.id }],
    } })).rejects.toMatchObject({ operation: 'save', stage: 'validate',
      providerCode: 'unsupported_reasoning_effort', message: expect.stringContaining('low、medium、high、xhigh、max') });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('preserves typed bridge status and provider code without leaking the cause', async () => {
    const codexBridge = bridge();
    codexBridge.proxyModels.mockRejectedValueOnce(Object.assign(
      new Error('Bearer bridge-secret'),
      { status: 429, code: 'rate_limit' },
    ));
    const operations = new ModelConnectionOperations({
      modelConfig: {
        getConnectionRuntime: vi.fn(() => ({
          revision: 2,
          connection: {
            id: 'codex',
            displayName: 'Codex',
            adapter: 'codexBridge',
            baseUrl: null,
            auth: { kind: 'oauth', provider: 'codex' },
            catalogDriver: 'codexBridge',
            apiKey: null,
          },
          models: [],
        })),
      } as unknown as ModelConfigService,
      codexBridge: codexBridge as unknown as CodexOAuthBridgeService,
      copilotBridge: bridge() as unknown as CopilotOAuthBridgeService,
    });

    const error = await operations.catalog('codex').catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(AdminHttpError);
    expect(error).toMatchObject({
      status: 502,
      code: 'upstream_error',
      details: {
        operation: 'catalog',
        stage: 'transport',
        connectionId: 'codex',
        upstreamStatus: 429,
        providerCode: 'rate_limit',
      },
    });
    expect(JSON.stringify(error)).not.toContain('bridge-secret');
  });

  it('uses the Codex bridge declared text reply protocol', async () => {
    const operations = new ModelConnectionOperations({
      modelConfig: {
        getConnectionRuntime: vi.fn(() => ({
          revision: 2,
          connection: {
            id: 'codex',
            displayName: 'Codex',
            adapter: 'codexBridge',
            baseUrl: null,
            auth: { kind: 'oauth', provider: 'codex' },
            catalogDriver: 'codexBridge',
            apiKey: null,
          },
          models: [],
        })),
      } as unknown as ModelConfigService,
      codexBridge: bridge() as unknown as CodexOAuthBridgeService,
      copilotBridge: bridge() as unknown as CopilotOAuthBridgeService,
    });

    const result = await operations.catalog('codex');

    expect(result.models).toEqual([{
      transportModel: 'bridge-model',
      displayName: 'bridge-model',
      requestMode: 'responses',
      structuredOutputProtocol: 'chat_reply_v1',
      metadataTags: [],
    }]);
  });

  it('redacts OAuth diagnostics and attempt errors in aggregate auth state', async () => {
    const copilotBridge = bridge('error');
    const operations = new ModelConnectionOperations({
      modelConfig: modelConfig(),
      codexBridge: bridge() as unknown as CodexOAuthBridgeService,
      copilotBridge: copilotBridge as unknown as CopilotOAuthBridgeService,
    });
    const aggregate = {
      connections: [{
        id: 'copilot',
        displayName: 'Copilot',
        adapter: 'copilotBridge',
        baseUrl: null,
        auth: { kind: 'oauth', provider: 'copilot' },
        catalogDriver: 'copilotBridge',
        credentialState: 'external',
        hasSecret: false,
      }],
    } as ModelConfigAggregate;

    const states = await operations.getAuthStates(aggregate);

    expect(states[0]).toMatchObject({
      connectionId: 'copilot',
      status: 'error',
      error: '[credential redacted]',
      attempt: { error: 'Bearer [redacted]' },
    });
    expect(JSON.stringify(states)).not.toContain('oauth-secret');
  });
});
