import { afterEach, beforeEach, vi } from 'vitest';
import { resetSharedReplyTransportCapabilityCaches } from '../../../../../src/plugins/reply/voice/generation.js';

vi.mock('../../../../../src/plugins/reply/delivery/migrate-native-history.js', () => ({ migrateDeliveryMarkers: async () => { } }));

vi.mock('../../../../../src/plugins/reply/native-chat.js', () => ({
  prepareNativeInput: async () => { },
  registerNativeChat: (ctx: any, delivery: any) => { ctx.nativeDelivery = delivery; return () => { }; },
}));

vi.mock('../../../../../src/plugins/reply/native-history.js', () => ({
  reconcileNativeHistory: (ctx: any, room: any, text: string) => ctx.chatluna.reconcileDeliveredHistory(room, text),
}));

vi.mock('../../../../../src/plugins/reply/native-tools.js', () => ({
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

vi.mock('../../../../../src/plugins/shared/prompt-context/index.js', async () => {
  const actual = await vi.importActual<typeof import('../../../../../src/plugins/shared/prompt-context/index.js')>(
    '../../../../../src/plugins/shared/prompt-context/index.js',
  );
  return {
    ...actual,
    beginPromptAssemblyTurn: promptAssemblyMocks.beginPromptAssemblyTurn,
    registerPromptFragment: promptAssemblyMocks.registerPromptFragment,
    peekPromptFragments: promptAssemblyMocks.peekPromptFragments,
    clearPromptAssemblyTurn: promptAssemblyMocks.clearPromptAssemblyTurn,
  };
});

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

export { hasStructuredFailureLog, loggerMocks, promptAssemblyMocks };
