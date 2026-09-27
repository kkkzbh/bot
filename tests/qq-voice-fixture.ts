import { afterEach, beforeEach, vi } from 'vitest';
import type { ModelRuntimeSnapshot } from '../src/plugins/model-config/index.js';
import {
  REPLY_DELIVERY_CHECKPOINT_TABLE,
  type ReplyDeliveryCheckpointRecord
} from '../src/plugins/reply/delivery/checkpoint-store.js';
import { apply } from '../src/plugins/reply/index.js';
import { resetSharedReplyTransportCapabilityCaches } from '../src/plugins/reply/voice/generation.js';
import {
  createTestModelRuntime,
  type TestModelRuntimeOptions,
} from './model-runtime-fixture.js';
import {
  nativeStructuredReplyContent,
  type TestStructuredReply
} from './structured-reply-fixture.js';

vi.mock('../src/plugins/reply/delivery/migrate-native-history.js', () => ({ migrateDeliveryMarkers: async () => { } }));

vi.mock('../src/plugins/reply/native-chat.js', () => ({
  prepareNativeInput: async () => { },
  registerNativeChat: (ctx: any, delivery: any) => { ctx.nativeDelivery = delivery; return () => { }; },
}));

vi.mock('../src/plugins/reply/native-history.js', () => ({
  reconcileNativeHistory: (ctx: any, room: any, text: string) => ctx.chatluna.reconcileDeliveredHistory(room, text),
}));

vi.mock('../src/plugins/reply/native-tools.js', () => ({
  resolveNativeToolMask: async () => ({ mode: 'all', allow: [], deny: [] }),
}));

vi.mock('koishi-plugin-chatluna/chains', () => ({
  ChainMiddlewareRunStatus: { STOP: 1, CONTINUE: 0 },
}));

const promptAssemblyMocks = vi.hoisted(() => ({
  beginPromptAssemblyTurn: vi.fn(),
  registerPromptFragment: vi.fn(),
  peekPromptFragments: vi.fn(() => []),
  clearPromptAssemblyTurn: vi.fn(),
}));

const loggerMocks = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
}));

// Exercise production element parsing and Schema; only diagnostic output is replaced.
vi.mock('koishi', async () => {
  const { createRequire } = await import('node:module');
  const actual = createRequire(import.meta.url)('koishi');
  class TestLogger {
    info = loggerMocks.info;
    warn = loggerMocks.warn;
    error = loggerMocks.error;
    debug = loggerMocks.debug;
  }
  return { ...actual, Logger: TestLogger };
});

vi.mock('../src/plugins/shared/prompt-context/index.js', async () => {
  const actual = await vi.importActual<typeof import('../src/plugins/shared/prompt-context/index.js')>(
    '../src/plugins/shared/prompt-context/index.js',
  );
  return {
    ...actual,
    beginPromptAssemblyTurn: promptAssemblyMocks.beginPromptAssemblyTurn,
    registerPromptFragment: promptAssemblyMocks.registerPromptFragment,
    peekPromptFragments: promptAssemblyMocks.peekPromptFragments,
    clearPromptAssemblyTurn: promptAssemblyMocks.clearPromptAssemblyTurn,
  };
});

type Middleware = (session: Record<string, any>, next: () => Promise<unknown>) => Promise<unknown>;

type EventHandler = (...args: any[]) => Promise<unknown> | unknown;

type ChainMiddleware = (session: Record<string, any>, context: Record<string, any>) => Promise<number>;

function createPersistentCheckpointDatabaseOverrides() {
  const rows = new Map<string, ReplyDeliveryCheckpointRecord>();
  return {
    rows,
    databaseGetImpl: async (table: string, query: Record<string, unknown>) => {
      if (table !== REPLY_DELIVERY_CHECKPOINT_TABLE) return [];
      return [...rows.values()]
        .filter((row) => Object.entries(query).every(([key, value]) => row[key as keyof typeof row] === value))
        .map((row) => ({ ...row }));
    },
    databaseUpsertImpl: async (table: string, records: Record<string, unknown>[]) => {
      if (table !== REPLY_DELIVERY_CHECKPOINT_TABLE) return;
      for (const record of records) {
        const checkpoint = record as unknown as ReplyDeliveryCheckpointRecord;
        rows.set(checkpoint.requestId, { ...checkpoint });
      }
    },
    databaseSetImpl: async (table: string, query: Record<string, unknown>, update: Record<string, unknown>) => {
      if (table !== REPLY_DELIVERY_CHECKPOINT_TABLE) return;
      const requestId = String(query.requestId ?? '');
      const record = rows.get(requestId);
      if (!record) throw new Error(`missing reply checkpoint ${requestId}`);
      Object.assign(record, update);
    },
    databaseRemoveImpl: async (table: string, query: Record<string, unknown>) => {
      if (table !== REPLY_DELIVERY_CHECKPOINT_TABLE) return;
      rows.delete(String(query.requestId ?? ''));
    },
  };
}

function createTestWav(durationMs = 100): ArrayBuffer {
  const sampleRate = 8_000;
  const channels = 1;
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const sampleCount = Math.max(1, Math.round((durationMs / 1000) * sampleRate));
  const dataSize = sampleCount * channels * bytesPerSample;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * channels * bytesPerSample, 28);
  buffer.writeUInt16LE(channels * bytesPerSample, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
}

function extractVisibleMessageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((part) => extractVisibleMessageText(part)).join('');
  if (!content || typeof content !== 'object') return String(content ?? '');

  const node = content as {
    type?: string;
    attrs?: { content?: unknown };
    children?: unknown[];
    toString?: () => string;
  };

  if (typeof node.attrs?.content === 'string') {
    return node.attrs.content;
  }

  if (node.type === 'at' && typeof (node as { attrs?: { id?: unknown } }).attrs?.id === 'string') {
    return `@${(node as { attrs?: { id?: string } }).attrs?.id}`;
  }

  if (Array.isArray(node.children) && node.children.length > 0) {
    return node.children.map((child) => extractVisibleMessageText(child)).join('');
  }

  return typeof node.toString === 'function' ? node.toString() : '';
}

function extractSentMessagePayloads(bot: { sendMessage: { mock: { calls: any[][] } } }): string[] {
  return bot.sendMessage.mock.calls.map((call: any[]) => extractVisibleMessageText(call[1]));
}

type ChainConstraint = { name: string; kind: 'after' | 'before'; target: string };

function createChainBuilder(store: Map<string, ChainMiddleware>, constraints: ChainConstraint[]) {
  return {
    middleware: vi.fn((name: string, middleware: ChainMiddleware) => {
      store.set(name, middleware);
      const builder = {
        after: (target: string) => {
          constraints.push({ name, kind: 'after', target });
          return builder;
        },
        before: (target: string) => {
          constraints.push({ name, kind: 'before', target });
          return builder;
        },
      };
      return builder;
    }),
  };
}

function createStoredResearchCompatibilityTail(conversationId: string) {
  return [
    {
      id: 'msg-human-1',
      role: 'human',
      parentId: null,
      conversationId,
      text: '上一轮用户输入',
      content: null,
      name: null,
      tool_calls: null,
      tool_call_id: null,
      additional_kwargs_binary: null,
      rawId: null,
    },
    {
      id: 'msg-ai-1',
      role: 'ai',
      parentId: 'msg-human-1',
      conversationId,
      text: '',
      content: null,
      name: null,
      tool_calls: [{ id: 'tool-submit', name: 'submit_reply_plan', args: { segments: [] } }],
      tool_call_id: null,
      additional_kwargs_binary: null,
      rawId: null,
    },
    {
      id: 'msg-tool-1',
      role: 'tool',
      parentId: 'msg-ai-1',
      conversationId,
      text: '{"segments":[{"kind":"text","content":"旧回复"}]}',
      content: null,
      name: 'submit_reply_plan',
      tool_calls: null,
      tool_call_id: 'tool-submit',
      additional_kwargs_binary: null,
      rawId: null,
    },
  ];
}

function createHarness(overrides: {
  canSendRecord?: boolean;
  canSendRecordImpl?: () => Promise<boolean>;
  includeInternalRequest?: boolean;
  pluginConfig?: Record<string, unknown>;
  naturalTriggerEnabled?: boolean;
  naturalTriggerVoiceAdmissionEnabled?: boolean;
  naturalTriggerGroups?: string[];
  replyInterruptEnabled?: boolean;
  createChatModelImpl?: (model: string) => Promise<{ invoke: (input: unknown, options?: Record<string, unknown>) => Promise<{ content?: unknown }> }>;
  databaseGetImpl?: (table: string, query: Record<string, unknown>) => Promise<any[]>;
  databaseSetImpl?: (table: string, query: Record<string, unknown>, data: Record<string, unknown>) => Promise<unknown>;
  databaseUpsertImpl?: (table: string, rows: Record<string, unknown>[]) => Promise<unknown>;
  databaseRemoveImpl?: (table: string, query: Record<string, unknown>) => Promise<unknown>;
  featureResolverImpl?: (session: Record<string, any>, featureKey: string) => Promise<boolean> | boolean;
  reconcileDeliveredHistory?: boolean;
  reconcileDeliveredHistoryImpl?: (room: Record<string, unknown>, finalVisibleText: string) => Promise<unknown>;
  chatChainInitially?: boolean;
  contextManager?: boolean;
  modelOptions?: TestModelRuntimeOptions;
  mutateModelSnapshot?: (snapshot: ModelRuntimeSnapshot) => void;
} = {}) {
  const middlewares: Middleware[] = [];
  const events = new Map<string, EventHandler[]>();
  const chainMiddlewares = new Map<string, ChainMiddleware>();
  const chainConstraints: ChainConstraint[] = [];
  const registeredTools = new Map<string, unknown>();
  const inject = vi.fn();
  const defaultConversations: Record<string, unknown>[] = [{ id: 'conv-1', latestMessageId: 'msg-tool-1' }];
  const defaultMessages: Record<string, unknown>[] = createStoredResearchCompatibilityTail('conv-1');
  const defaultRows = (table: string, query: Record<string, unknown>) => {
    if (table === 'chatluna_conversation') {
      return defaultConversations.filter((row) =>
        Object.entries(query).every(([key, value]) => row[key] === value),
      );
    }
    if (table === 'chatluna_message') {
      return defaultMessages.filter((row) =>
        Object.entries(query).every(([key, value]) => row[key] === value),
      );
    }
    return [];
  };

  const database = {
    get: vi.fn(async (table: string, query: Record<string, unknown>) => {
      if (overrides.databaseGetImpl) {
        return overrides.databaseGetImpl(table, query);
      }
      return defaultRows(table, query);
    }),
    upsert: vi.fn(async (table: string, rows: Record<string, unknown>[]) => {
      if (overrides.databaseUpsertImpl) {
        return overrides.databaseUpsertImpl(table, rows);
      }
      return undefined;
    }),
    set: vi.fn(async (table: string, query: Record<string, unknown>, data: Record<string, unknown>) => {
      if (overrides.databaseSetImpl) {
        return overrides.databaseSetImpl(table, query, data);
      }
      for (const row of defaultRows(table, query)) {
        Object.assign(row, data);
      }
      return undefined;
    }),
    remove: vi.fn(async (table: string, query: Record<string, unknown>) => {
      if (overrides.databaseRemoveImpl) {
        return overrides.databaseRemoveImpl(table, query);
      }
      const rows = table === 'chatluna_conversation'
        ? defaultConversations
        : table === 'chatluna_message'
          ? defaultMessages
          : [];
      for (let index = rows.length - 1; index >= 0; index--) {
        if (Object.entries(query).every(([key, value]) => rows[index][key] === value)) {
          rows.splice(index, 1);
        }
      }
      return undefined;
    }),
  };

  const internal: Record<string, any> = {
    canSendRecord: vi.fn(async () => {
      if (overrides.canSendRecordImpl) return overrides.canSendRecordImpl();
      return overrides.canSendRecord ?? true;
    }),
    getRecord: vi.fn(async (file: string) => ({ file })),
    getGroupMemberList: vi.fn(async (): Promise<Array<{ user_id: string | number; card?: string; nickname?: string }>> => []),
    sendPrivateMsg: vi.fn(async () => 'msg-id'),
    sendGroupMsg: vi.fn(async () => 'msg-id'),
  };

  const bot = {
    platform: 'onebot',
    selfId: 'bot-1',
    internal,
    sendMessage: vi.fn(async () => ['msg-id']),
  };

  if (overrides.includeInternalRequest !== false) {
    bot.internal._request = vi.fn(async () => ({ retcode: 0, data: { yes: true } }));
  }

  const chatChain = {
    ...createChainBuilder(chainMiddlewares, chainConstraints),
    receiveMessage: vi.fn(async () => false),
  };
  const chatluna: Record<string, any> = {
    platform: {
      registerTool: vi.fn((name: string, tool: unknown) => {
        registeredTools.set(name, tool);
        return () => {
          registeredTools.delete(name);
        };
      }),
    },
    createChatModel: vi.fn(async (model: string) => ({
      value: await (overrides.createChatModelImpl?.(model) ??
        Promise.resolve({
          invoke: async () => ({
            content: nativeStructuredReplyContent({
              decision: 'reply',
              outbound_messages: [{ type: 'message', content: '默认回复' }],
            }),
          }),
        })),
    })),
    conversationRuntime: {
      clearConversationCache: vi.fn(async () => true),
    },
  };
  if (overrides.reconcileDeliveredHistory !== false) {
    chatluna.reconcileDeliveredHistory = vi.fn(async (room: Record<string, unknown>, finalVisibleText: string) => {
      if (overrides.reconcileDeliveredHistoryImpl) {
        return overrides.reconcileDeliveredHistoryImpl(room, finalVisibleText);
      }
      return {
        deletedMessageIds: ['msg-tool-1', 'msg-ai-1'],
        latestId: 'msg-ai-normalized',
        normalizedMessageId: 'msg-ai-normalized',
        normalizedText: finalVisibleText,
        requestBoundaryFound: true,
      };
    });
  }
  if (overrides.contextManager !== false) {
    chatluna.contextManager = { inject };
  }
  if (overrides.chatChainInitially !== false) {
    chatluna.chatChain = chatChain;
  }
  const models = createTestModelRuntime(overrides.modelOptions);
  overrides.mutateModelSnapshot?.(models.snapshot);

  const ctx = {
    parallel: vi.fn(async () => []),
    emit: vi.fn(),
    nativeDelivery: undefined as any,
    baseDir: process.cwd(),
    bots: [bot],
    chatluna,
    featurePolicy: {
      resolveFeatureEnabled: vi.fn(async (session: Record<string, any>, featureKey: string) => {
        if (overrides.featureResolverImpl) {
          return overrides.featureResolverImpl(session, featureKey);
        }
        if (featureKey === 'replyInterruptEnabled') {
          return overrides.replyInterruptEnabled ?? false;
        }
        return true;
      }),
    },
    modelConfig: models.modelConfig,
    naturalTriggerConfig: {
      getRuntimeSnapshot: () => {
        const allowedGroupIds = overrides.naturalTriggerGroups ?? ['group-100'];
        return {
          revision: 1,
          config: {
            enabled: overrides.naturalTriggerEnabled ?? true,
            allowedGroupIds,
            voiceAdmission: {
              enabled: overrides.naturalTriggerVoiceAdmissionEnabled ?? true,
            },
          },
          allowedGroupIds: new Set(allowedGroupIds),
        };
      },
    },
    toolPolicy: {},
    provide: vi.fn(),
    set(name: string, value: unknown) { (this as Record<string, unknown>)[name] = value; },
    database,
    model: {
      extend: vi.fn(),
    },
    get: vi.fn((name: string) => {
      if (name !== 'chatluna') return undefined;
      return chatluna;
    }),
    middleware: vi.fn((handler: Middleware) => {
      middlewares.push(handler);
    }),
    on: vi.fn((name: string, handler: EventHandler) => {
      const existing = events.get(name) ?? [];
      existing.push(handler);
      events.set(name, existing);
    }),
  };

  apply(ctx as never, {
    inputEnabled: true,
    outputEnabled: true,
    asrBaseUrl: 'http://127.0.0.1:8081',
    asrApiKey: 'qqbot-voice-asr-token',
    ttsBaseUrl: 'http://127.0.0.1:8082',
    ttsApiKey: 'qqbot-voice-tts-token',
    inputMaxSeconds: 60,
    outputMaxWords: 80,
    outputMaxSeconds: 45,
    voiceOutputLanguage: 'zh',
    transcribeTimeoutMs: 30_000,
    synthTimeoutMs: 300_000,
    replyInterruptCollectWindowMs: 400,
    replyInterruptMaxPendingInputs: 8,
    ...overrides.pluginConfig,
  });

  return {
    ctx,
    inbound: middlewares[0],
    voiceRuntime: (ctx as unknown as { qqbotVoice: import('../src/plugins/reply/index.js').RuntimeConfig }).qqbotVoice,
    capabilityMiddleware: middlewares[1],
    ready: (events.get('ready') ?? [])[0],
    getPrepare: () => chainMiddlewares.get('qqbot_reply_runtime_prepare'),
    getPolicy: () => chainMiddlewares.get('qqbot_reply_transport_policy'),
    getPromptCompiler: () => chainMiddlewares.get('qqbot_reply_prompt_compiler'),
    getExecutor: () => chainMiddlewares.get('qqbot_reply_plan_executor'),
    getChainConstraints: () => chainConstraints,
    getProgressCallbacksProvider: () => (input: any) => ({
      handleCustomEvent: async (_name: string, payload: any) => {
        for (const step of payload.event.steps ?? []) ctx.nativeDelivery.observe(input.session.state.qqReplyTransport.runId, step.action.tool, step.observation);
      }
    }),
    speak: (session: Record<string, any>, text = '这件事听起来确实让人难受。') => ctx.nativeDelivery.say({ session, requestId: session.state.qqReplyTransport.runId }, text),
    registeredTools,
    chatChain,
    chatChainAdded: (events.get('chatluna/chat-chain-added') ?? [])[0],
    setChatChainAvailable: () => {
      chatluna.chatChain = chatChain;
    },
    chatluna,
    inject,
    bot,
    database,
  };
}

function createSession(bot: Record<string, any>, overrides: Record<string, unknown> = {}): Record<string, any> {
  const content = overrides.content ?? '';
  return {
    platform: 'onebot',
    channelId: 'group-100',
    guildId: 'group-100',
    userId: 'u1',
    content,
    stripped: { content: String(overrides.strippedContent ?? content) },
    state: {},
    bot,
    send: vi.fn(async () => ['msg-id']),
    ...overrides,
  };
}

function createPluginRoom(conversationId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    conversationId,
    model: 'qqbot-primary/main-chat',
    preset: 'sakiko',
    chatMode: 'plugin',
    ...overrides,
  };
}

function createPluginConversation(conversationId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return createPluginConversationFromRoom(createPluginRoom(conversationId, overrides));
}

function createPluginConversationFromRoom(room: Record<string, unknown>): Record<string, unknown> {
  const conversationId = String(room.conversationId ?? '').trim();
  if (!conversationId) {
    throw new Error('test conversation requires conversationId');
  }
  return {
    conversationId,
    effectiveModel: room.model,
    effectivePreset: room.preset,
    effectiveChatMode: room.chatMode,
    conversation: {
      id: conversationId,
      model: room.model,
      preset: room.preset,
      chatMode: room.chatMode,
    },
  };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function createReplyV2Response(
  input: string | Record<string, unknown>,
  capabilities: { canVoice?: boolean; canMeme?: boolean } = {},
) {
  const reply: TestStructuredReply =
    typeof input === 'string'
      ? {
        decision: 'reply',
        outbound_messages: [{ type: 'message', content: input }],
      }
      : input as TestStructuredReply;
  return {
    content: nativeStructuredReplyContent(reply, capabilities),
    additional_kwargs: {},
  };
}

function createChatReplyV1Response(content: string, nonce: string) {
  return {
    content: [
      `CHAT_REPLY_V1 ${nonce}`,
      'DECISION reply',
      'BEGIN message',
      ...content.split('\n').map((line) => `|${line}`),
      'END',
      `DONE ${nonce}`,
    ].join('\n'),
    additional_kwargs: {},
  };
}

function createRawChatReplyV1Response(lines: string[]) {
  return {
    content: lines.join('\n'),
    additional_kwargs: {},
  };
}

function createRawReplyResponse(
  content: unknown,
  providerDiagnostic: Record<string, unknown> | null = null,
) {
  return {
    content,
    additional_kwargs:
      providerDiagnostic == null
        ? {}
        : {
          __chatluna_provider_response_diagnostic_v1: providerDiagnostic,
        },
  };
}

type TestReplyProtocol = 'native_chat_json_schema' | 'native_responses_json_schema' | 'chat_reply_v1';

function createExecutorInputMessage(
  content: unknown = '普通聊聊',
  protocol: TestReplyProtocol = 'native_chat_json_schema',
) {
  return {
    content,
    additional_kwargs: {
      qqbot_final_response_contract: { protocol },
    },
  };
}

function withExecutorInputContract<T extends { additional_kwargs?: Record<string, unknown> }>(
  inputMessage: T,
  protocol: TestReplyProtocol = 'native_chat_json_schema',
): T & { additional_kwargs: Record<string, unknown> } {
  return {
    ...inputMessage,
    additional_kwargs: {
      ...(inputMessage.additional_kwargs ?? {}),
      qqbot_final_response_contract: { protocol },
    },
  };
}

function hasStructuredFailureLog(args: {
  conversationId: string;
  messageId: string;
  failureKind: string;
  requestMode?: string;
  providerOutputTokens?: string;
}): boolean {
  return loggerMocks.error.mock.calls.some((call) => {
    const [
      message,
      runId,
      conversationId,
      messageId,
      queueKey,
      actorKey,
      failureKind,
      requestMode,
      providerOutputTokens,
    ] = call;

    return (
      String(message).includes('reply plan executor suppressed structured model failure') &&
      typeof runId === 'string' &&
      conversationId === args.conversationId &&
      messageId === args.messageId &&
      String(queueKey).includes('group:group-100') &&
      String(actorKey).includes('group:group-100:user:u1') &&
      failureKind === args.failureKind &&
      (args.requestMode == null || requestMode === args.requestMode) &&
      (args.providerOutputTokens == null || providerOutputTokens === args.providerOutputTokens)
    );
  });
}

function createStickerState(availableCount = 1) {
  const entry = {
    id: 'bored',
    file: 'images/personas/sakiko/bored.png',
    hash: 'hash-1',
    mime: 'image/png',
    scopes: ['persona:sakiko'],
    caption: '无语少女',
    keywords: ['无语'],
    moods: ['无语'],
    scenes: ['吐槽'],
    historyLabel: '无语少女',
    confidence: 0.95,
    buffer: Buffer.from('fake-sticker'),
  };

  return {
    catalog: {
      version: 1,
      generatedAt: '2026-03-23T00:00:00.000Z',
      model: 'test-model',
      entries: [entry],
      byId: new Map([[entry.id, entry]]),
    },
    preset: 'sakiko',
    availableCount,
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  resetSharedReplyTransportCapabilityCaches();
  promptAssemblyMocks.registerPromptFragment.mockReset();
  promptAssemblyMocks.beginPromptAssemblyTurn.mockReset();
  promptAssemblyMocks.peekPromptFragments.mockReset();
  promptAssemblyMocks.peekPromptFragments.mockReturnValue([]);
  promptAssemblyMocks.clearPromptAssemblyTurn.mockReset();
  loggerMocks.info.mockReset();
  loggerMocks.warn.mockReset();
  loggerMocks.error.mockReset();
  loggerMocks.debug.mockReset();
  vi.stubEnv('ONEBOT_SELF_ID', 'bot-1');
  vi.stubEnv('QQ_VOICE_INPUT_ENABLED', 'true');
  vi.stubEnv('QQ_VOICE_OUTPUT_ENABLED', 'true');
  vi.stubEnv('QQ_VOICE_ASR_BASE_URL', 'http://127.0.0.1:8081');
  vi.stubEnv('QQ_VOICE_ASR_API_KEY', 'qqbot-voice-asr-token');
  vi.stubEnv('QQ_VOICE_TTS_BASE_URL', 'http://127.0.0.1:8082');
  vi.stubEnv('QQ_VOICE_TTS_API_KEY', 'qqbot-voice-tts-token');
  vi.stubEnv('QQ_VOICE_OUTPUT_LANGUAGE', 'zh');
  vi.stubEnv('QQBOT_REPLY_INTERRUPT_ENABLED', 'false');
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

export { createChatReplyV1Response, createExecutorInputMessage, createHarness, createPersistentCheckpointDatabaseOverrides, createPluginConversation, createPluginConversationFromRoom, createPluginRoom, createRawChatReplyV1Response, createRawReplyResponse, createReplyV2Response, createSession, createStickerState, createTestWav, extractSentMessagePayloads, extractVisibleMessageText, flushMicrotasks, hasStructuredFailureLog, loggerMocks, promptAssemblyMocks, withExecutorInputContract };
