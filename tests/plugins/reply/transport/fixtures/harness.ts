import { vi } from 'vitest';
import type { ModelRuntimeSnapshot } from '../../../../../src/plugins/model-config/index.js';
import { REPLY_DELIVERY_CHECKPOINT_TABLE, type ReplyDeliveryCheckpointRecord } from '../../../../../src/plugins/reply/delivery/checkpoint-store.js';
import { apply } from '../../../../../src/plugins/reply/index.js';
import { createTestModelRuntime, type TestModelRuntimeOptions } from '../../../../support/model-runtime-fixture.js';
import { nativeStructuredReplyContent } from '../structured-reply-fixture.js';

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

function createStoredResearchHistory(conversationId: string) {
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
  const defaultMessages: Record<string, unknown>[] = createStoredResearchHistory('conv-1');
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
    voiceRuntime: (ctx as unknown as { qqbotVoice: import('../../../../../src/plugins/reply/index.js').RuntimeConfig }).qqbotVoice,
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

export { createHarness, createPersistentCheckpointDatabaseOverrides };
