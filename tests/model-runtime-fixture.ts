import {
  CanonicalModelBindingResolver,
  ModelRuntimeClient,
  type ModelBinding,
  type ModelConfigService,
  type ModelConnectionExecutor,
  type ModelDefinition,
  type ModelRuntimeSnapshot,
  type ResolvedModelTarget,
} from '../src/plugins/model-config/index.js';

export interface TestModelRuntimeOptions {
  revision?: number;
  mainRequestMode?: 'chat_completions' | 'responses';
  mainProtocol?:
    | 'native_chat_json_schema'
    | 'native_responses_json_schema'
    | 'chat_reply_v1'
    | null;
  mainStructuredOutput?: boolean;
  mainRequestDefaults?: ModelDefinition['requestDefaults'];
  stickerIndexMode?: 'dedicated' | 'disabled';
  executor?: ModelConnectionExecutor;
}

export interface TestModelRuntime {
  snapshot: ModelRuntimeSnapshot;
  modelConfig: ModelConfigService;
  modelRuntime: ModelRuntimeClient;
  executor: ModelConnectionExecutor;
  mainTarget: ResolvedModelTarget;
}

export function createTestModelRuntime(
  options: TestModelRuntimeOptions = {},
): TestModelRuntime {
  const mainRequestMode = options.mainRequestMode ?? 'chat_completions';
  const mainProtocol = options.mainProtocol === undefined
    ? (mainRequestMode === 'responses'
      ? 'native_responses_json_schema'
      : 'native_chat_json_schema')
    : options.mainProtocol;
  const mainStructuredOutput = options.mainStructuredOutput
    ?? mainProtocol !== null;
  const executor = options.executor ?? {
    async execute(request) {
      return { text: '{}' };
    },
  };
  const bindings: ModelBinding[] = [
    {
      workload: 'main.chat',
      mode: 'dedicated',
      connectionId: 'primary',
      modelId: 'main-chat',
    },
    options.stickerIndexMode === 'disabled'
      ? {
          workload: 'sticker.index',
          mode: 'disabled',
        }
      : {
          workload: 'sticker.index',
          mode: 'dedicated',
          connectionId: 'primary',
          modelId: 'sticker-index',
        },
  ];
  const snapshot: ModelRuntimeSnapshot = {
    revision: options.revision ?? 7,
    connections: [{
      id: 'primary',
      displayName: 'Primary',
      adapter: 'openaiCompatible',
      baseUrl: 'https://models.example.test/v1',
      auth: { kind: 'none' },
      catalogDriver: 'static',
      apiKey: null,
    }],
    models: [
      {
        id: 'main-chat',
        connectionId: 'primary',
        displayName: 'Main Chat',
        transportModel: 'provider-main-chat',
        contextSize: 131_072,
        requestMode: mainRequestMode,
        structuredOutputProtocol: mainProtocol,
        capabilities: {
          vision: true,
          tools: true,
          structuredOutput: mainStructuredOutput,
        },
        timeoutMs: 90_000,
        requestDefaults: options.mainRequestDefaults ?? {},
      },
      {
        id: 'alternate-chat',
        connectionId: 'primary',
        displayName: 'Alternate Chat',
        transportModel: 'provider-alternate-chat',
        contextSize: 65_536,
        requestMode: mainRequestMode,
        structuredOutputProtocol: mainProtocol,
        capabilities: {
          vision: true,
          tools: true,
          structuredOutput: true,
        },
        timeoutMs: 90_000,
        requestDefaults: options.mainRequestDefaults ?? {},
      },
      {
        id: 'sticker-index',
        connectionId: 'primary',
        displayName: 'Sticker Index',
        transportModel: 'provider-sticker-index',
        contextSize: 16_384,
        requestMode: 'chat_completions',
        structuredOutputProtocol: 'native_chat_json_schema',
        capabilities: {
          vision: true,
          tools: false,
          structuredOutput: true,
        },
        timeoutMs: 15_000,
        requestDefaults: {},
      },
    ],
    bindings,
  };
  const modelRuntime = new ModelRuntimeClient(
    snapshot,
    new Map([['primary', executor]]),
  );
  const mainTarget = new CanonicalModelBindingResolver(snapshot)
    .resolve('main.chat')
    .target;
  if (!mainTarget) throw new Error('test main.chat binding is invalid.');

  return {
    snapshot,
    modelConfig: {
      getRuntimeSnapshot: () => snapshot,
    } as ModelConfigService,
    modelRuntime,
    executor,
    mainTarget,
  };
}
