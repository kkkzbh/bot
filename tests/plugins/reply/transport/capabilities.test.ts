import './fixtures/setup.js';
import { describe, expect, it, vi } from 'vitest';
import { sendVoiceByBridge } from '../../../../src/plugins/admin-api/voice-bridge.js';
import { ensureCanSendRecord } from '../../../../src/plugins/reply/index.js';
import { loggerMocks } from './fixtures/setup.js';
import { createHarness } from './fixtures/harness.js';
import { createSession, flushMicrotasks } from './fixtures/messages.js';

describe('reply transport / capabilities', () => {
  it('reports missing onebot rpc transport as a typed capability failure', async () => {
    const { bot } = createHarness({ includeInternalRequest: false });
    const capabilityCache = new Map<string, boolean>([['onebot:bot-1', true]]);

    await expect(ensureCanSendRecord(bot as never, capabilityCache, true)).rejects.toMatchObject({
      failure: {
        code: 'platform_capability_rpc',
        stage: 'platform_capability',
        operation: 'onebot.can_send_record',
      },
    });
    expect(capabilityCache.has('onebot:bot-1')).toBe(false);
    expect(bot.internal.canSendRecord).not.toHaveBeenCalled();
    expect(
      loggerMocks.warn.mock.calls.some(([message]) => String(message).includes('fallback to optimistic record support')),
    ).toBe(false);
  });

  it('preserves _request probe errors as typed capability failures', async () => {
    const { bot } = createHarness({
      canSendRecordImpl: async () => {
        throw new Error('_request is not a function');
      },
    });
    const capabilityCache = new Map<string, boolean>([['onebot:bot-1', true]]);

    await expect(ensureCanSendRecord(bot as never, capabilityCache, true)).rejects.toMatchObject({
      failure: {
        code: 'platform_capability_rpc',
        stage: 'platform_capability',
        operation: 'onebot.can_send_record',
      },
    });
    expect(capabilityCache.has('onebot:bot-1')).toBe(false);
    expect(bot.internal.canSendRecord).toHaveBeenCalledTimes(1);
    expect(
      loggerMocks.warn.mock.calls.some(([message]) => String(message).includes('fallback to optimistic record support')),
    ).toBe(false);
  });

  it('does not persist a negative onebot record capability observation', async () => {
    let supported = false;
    const { bot } = createHarness({
      canSendRecordImpl: async () => supported,
    });
    const capabilityCache = new Map<string, boolean>();

    await expect(ensureCanSendRecord(bot as never, capabilityCache)).resolves.toBe(false);
    expect(capabilityCache.has('onebot:bot-1')).toBe(false);

    supported = true;
    await expect(ensureCanSendRecord(bot as never, capabilityCache)).resolves.toBe(true);
    expect(bot.internal.canSendRecord).toHaveBeenCalledTimes(2);
    expect(capabilityCache.get('onebot:bot-1')).toBe(true);
  });

  it('returns bot_unavailable from the voice bridge when onebot rpc transport is not ready', async () => {
    vi.stubEnv('ONEBOT_SELF_ID', 'bot-1');
    vi.stubEnv('QQ_VOICE_OUTPUT_ENABLED', 'true');
    vi.stubEnv('QQ_VOICE_TTS_BASE_URL', 'http://tts.local');
    vi.stubEnv('QQ_VOICE_TTS_API_KEY', 'qqbot-voice-tts-token');
    const { bot, voiceRuntime } = createHarness({ includeInternalRequest: false });

    await expect(
      sendVoiceByBridge({ bots: [bot], qqbotVoice: voiceRuntime } as never, {
        chatType: 'private',
        targetId: 'u1',
        text: '你好', language: 'zh', style: 'black',
      }),
    ).rejects.toMatchObject({
      status: 503,
      code: 'bot_unavailable',
    });
  });

  it('requires ONEBOT_SELF_ID for voice bridge bot resolution instead of selecting the first onebot bot', async () => {
    vi.stubEnv('ONEBOT_SELF_ID', '');
    vi.stubEnv('QQ_VOICE_OUTPUT_ENABLED', 'true');
    vi.stubEnv('QQ_VOICE_TTS_BASE_URL', 'http://tts.local');
    vi.stubEnv('QQ_VOICE_TTS_API_KEY', 'qqbot-voice-tts-token');
    const { bot, voiceRuntime } = createHarness();

    await expect(
      sendVoiceByBridge({ bots: [bot], qqbotVoice: voiceRuntime } as never, {
        chatType: 'private',
        targetId: 'u1',
        text: '你好', language: 'zh', style: 'black',
      }),
    ).rejects.toMatchObject({
      status: 503,
      code: 'bot_unavailable',
      message: 'ONEBOT_SELF_ID is required for voice bridge bot resolution',
    });
    expect(bot.internal.canSendRecord).not.toHaveBeenCalled();
  });

  it('returns record_unavailable from the voice bridge when can_send_record is false', async () => {
    vi.stubEnv('ONEBOT_SELF_ID', 'bot-1');
    vi.stubEnv('QQ_VOICE_OUTPUT_ENABLED', 'true');
    vi.stubEnv('QQ_VOICE_TTS_BASE_URL', 'http://tts.local');
    vi.stubEnv('QQ_VOICE_TTS_API_KEY', 'qqbot-voice-tts-token');
    const { bot, voiceRuntime } = createHarness({ canSendRecord: false });

    await expect(
      sendVoiceByBridge({ bots: [bot], qqbotVoice: voiceRuntime } as never, {
        chatType: 'group',
        targetId: '100',
        text: '你好', language: 'zh', style: 'black',
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'record_unavailable',
    });
  });

  it('uses the active reply configuration for bridge availability', async () => {
    vi.stubEnv('QQ_VOICE_OUTPUT_ENABLED', 'true');
    const { bot, voiceRuntime } = createHarness({ pluginConfig: { outputEnabled: false } });
    await expect(sendVoiceByBridge({ bots: [bot], qqbotVoice: voiceRuntime } as never, {
      chatType: 'private', targetId: 'u1', text: '你好', language: 'zh', style: 'black',
    })).rejects.toMatchObject({ status: 503, code: 'voice_output_disabled' });
    expect(bot.internal.canSendRecord).not.toHaveBeenCalled();
  });

  it('delays the initial tts health probe until after startup grace period', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { ready } = createHarness();

    await ready();
    expect(fetchMock.mock.calls.some((call: any[]) => String(call[0]).includes('/healthz'))).toBe(false);

    await vi.advanceTimersByTimeAsync(14_999);
    expect(fetchMock.mock.calls.some((call: any[]) => String(call[0]).includes('/healthz'))).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock.mock.calls.some((call: any[]) => String(call[0]).includes('http://127.0.0.1:8082/healthz'))).toBe(true);
  });

  it('refreshes platform and tts capability before an explicit voice turn', async () => {
    let canSendRecord = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'http://127.0.0.1:8082/healthz') {
        return new Response('ok', { status: 200 });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const { capabilityMiddleware, bot } = createHarness({
      canSendRecordImpl: async () => canSendRecord,
    });
    bot.selfId = 'bot-explicit-refresh';
    const normal = createSession(bot, {
      content: '晚上好',
      strippedContent: '晚上好',
    });
    await capabilityMiddleware?.(normal, async () => undefined);
    expect(normal.state.qqReplyTransport.capabilitySnapshot.canVoice).toBe(false);

    canSendRecord = true;
    const explicit = createSession(bot, {
      content: '我有点睡不着，给我发一小段语音说晚安。',
      strippedContent: '我有点睡不着，给我发一小段语音说晚安。',
    });
    await capabilityMiddleware?.(explicit, async () => undefined);

    expect(bot.internal.canSendRecord).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:8082/healthz',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(explicit.state.qqReplyTransport.capabilitySnapshot).toMatchObject({
      canVoice: true,
      voiceFailure: null,
    });
  });

  it('amortizes tts probing across turns and refreshes again on the 12th turn', async () => {
    vi.useFakeTimers();
    const { ready, capabilityMiddleware, bot } = createHarness();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'http://127.0.0.1:8082/healthz') {
        return new Response('ok', { status: 200 });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    await ready();
    await vi.advanceTimersByTimeAsync(15_000);
    await flushMicrotasks();

    const session = createSession(bot, {
      content: '普通聊天',
      strippedContent: '普通聊天',
    });

    for (let index = 0; index < 11; index += 1) {
      await capabilityMiddleware?.(session, async () => undefined);
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await capabilityMiddleware?.(session, async () => undefined);
    await flushMicrotasks();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
