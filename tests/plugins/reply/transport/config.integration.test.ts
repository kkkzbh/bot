import './fixtures/setup.js';
import { describe, expect, it, vi } from 'vitest';
import {
  ReplyDeliveryCheckpointStore
} from '../../../../src/plugins/reply/delivery/checkpoint-store.js';
import { apply, inject } from '../../../../src/plugins/reply/index.js';
import { createHarness, createPersistentCheckpointDatabaseOverrides } from './fixtures/harness.js';
import { flushMicrotasks } from './fixtures/messages.js';

describe('reply transport / config', () => {
  it('declares required services so reply plan middleware can register on the live chat chain', () => {
    expect(inject).toEqual(
      expect.objectContaining({
        required: expect.arrayContaining([
          'chatluna',
          'database',
          'featurePolicy',
          'modelConfig',
          'naturalTriggerConfig',
          'toolPolicy',
          'qqbotAttachment',
        ]),
      }),
    );
  });

  it('fails fast without the required feature policy service', () => {
    expect(() =>
      apply({
        bots: [],
        chatluna: {},
        database: {},
        get: vi.fn(),
        middleware: vi.fn(),
        on: vi.fn(),
      } as never, {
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
      }),
    ).toThrow('qq-voice requires featurePolicy service.');
  });

  it('starts server voice output with the local CPU gateway', () => {
    vi.stubEnv('QQBOT_ENV_BASE_FILE', '/opt/qqbot/current/.env.server');

    expect(() =>
      createHarness({
        pluginConfig: {
          inputEnabled: false,
        },
      }),
    ).not.toThrow();
  });

  it('fails fast when voice output is enabled without a TTS endpoint', () => {
    expect(() =>
      createHarness({
        pluginConfig: {
          ttsBaseUrl: '',
          ttsApiKey: 'qqbot-voice-tts-token',
        },
      }),
    ).toThrow('QQ voice output is enabled but QQ_VOICE_TTS_BASE_URL is empty.');
  });

  it('allows an explicitly configured HTTP TTS service', () => {
    vi.stubEnv('QQBOT_ENV_BASE_FILE', '/opt/qqbot/current/.env.server');

    expect(() =>
      createHarness({
        pluginConfig: {
          inputEnabled: false,
          ttsBaseUrl: 'https://tts.example.test',
          ttsApiKey: 'qqbot-voice-tts-token',
        },
      }),
    ).not.toThrow();
  });

  it.each(['asrBaseUrl', 'ttsBaseUrl'] as const)('rejects unresolved or malformed %s at configuration time without leaking its value', key => {
    for (const value of ['${{ env.PRIVATE_ENDPOINT }}', 'relative/private', 'file:///private', 'https://user:private@example.test']) {
      expect(() => createHarness({ pluginConfig: { [key]: value } })).toThrow(`QQ voice ${key} must be`);
      try { createHarness({ pluginConfig: { [key]: value } }); } catch (error) {
        expect((error as Error).message).not.toContain(value);
      }
    }
  });

  it('does not preheat canSendRecord during ready', async () => {
    const { ready, bot } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();

    expect(bot.internal.canSendRecord).not.toHaveBeenCalled();
  });

  it('registers policy, prompt compiler, and executor middlewares on ready', async () => {
    const { ready, getPrepare, getPolicy, getPromptCompiler, getExecutor, getChainConstraints } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();

    expect(getPrepare()).toBeTypeOf('function');
    expect(getPolicy()).toBeTypeOf('function');
    expect(getPromptCompiler()).toBeTypeOf('function');
    expect(getExecutor()).toBeTypeOf('function');
    expect(getChainConstraints()).toContainEqual({
      name: 'qqbot_reply_runtime_prepare',
      kind: 'after',
      target: 'resolve_conversation',
    });
    expect(getChainConstraints()).toContainEqual({
      name: 'qqbot_reply_runtime_prepare',
      kind: 'after',
      target: 'chatluna_model_guard',
    });
    expect(getChainConstraints()).not.toContainEqual({
      name: 'qqbot_reply_runtime_prepare',
      kind: 'after',
      target: 'resolve_room',
    });
  });

  it('registers live reply traffic before durable delivery recovery completes', async () => {
    const persistence = createPersistentCheckpointDatabaseOverrides();
    let releaseNormalization: (result: { requestBoundaryFound: true }) => void = () => { };
    const normalizationGate = new Promise<{ requestBoundaryFound: true }>((resolve) => {
      releaseNormalization = resolve;
    });
    const harness = createHarness({
      ...persistence,
      reconcileDeliveredHistoryImpl: async () => normalizationGate,
    });
    const store = new ReplyDeliveryCheckpointStore(harness.database as never, () => 100);
    const checkpoint = await store.beginRequest('request-startup-recovery', 'conv-startup-recovery');
    const units = [{
      index: 0,
      kind: 'text-line',
      payload: { content: '已送达' },
      historyText: '已送达',
      persistToHistory: true,
    }];
    await store.setPlannedUnits(checkpoint, units);
    await store.beginUnit(checkpoint, 0);
    await store.confirmUnit(checkpoint, units[0], ['message-startup']);

    const readyPromise = harness.ready();
    await flushMicrotasks();
    expect(harness.getPrepare()).toBeTypeOf('function');
    expect(persistence.rows.size).toBe(1);

    releaseNormalization({ requestBoundaryFound: true });
    await readyPromise;
    expect(harness.getPrepare()).toBeTypeOf('function');
    expect(persistence.rows.size).toBe(0);
  });

  it('registers reply runtime middlewares after ChatLuna adds the chat chain', async () => {
    const {
      ready,
      chatChainAdded,
      setChatChainAvailable,
      getPrepare,
      getPolicy,
      getPromptCompiler,
      getExecutor,
      chatChain,
    } = createHarness({ chatChainInitially: false });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();

    expect(getPrepare()).toBeUndefined();
    expect(getPolicy()).toBeUndefined();
    expect(getPromptCompiler()).toBeUndefined();
    expect(getExecutor()).toBeUndefined();

    setChatChainAvailable();
    await chatChainAdded?.();

    expect(getPrepare()).toBeTypeOf('function');
    expect(getPolicy()).toBeTypeOf('function');
    expect(getPromptCompiler()).toBeTypeOf('function');
    expect(getExecutor()).toBeTypeOf('function');
    expect(chatChain.middleware).toHaveBeenCalledTimes(6);

    await chatChainAdded?.();
    expect(chatChain.middleware).toHaveBeenCalledTimes(6);
  });

  it('fails fast when ChatLuna exposes a chain without contextManager', async () => {
    const { ready } = createHarness({ contextManager: false });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await expect(ready()).rejects.toThrow('reply runtime requires chatluna.contextManager.');
  });
});
