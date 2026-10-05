import './fixtures/setup.js';
import { describe, expect, it, vi } from 'vitest';
import { ReplyRuntime } from '../../../../src/plugins/reply/runtime/index.js';
import { loggerMocks } from './fixtures/setup.js';
import { createHarness } from './fixtures/harness.js';
import { createChatReplyV1Response, createExecutorInputMessage, createPluginConversation, createNativeReplyResponse, createSession, createTestWav, extractSentMessagePayloads, extractVisibleMessageText, flushMicrotasks } from './fixtures/messages.js';

describe('reply transport / voice', () => {
  it('executes a voice structured reply through the executor', async () => {
    const { ready, getExecutor, bot, chatluna } = createHarness();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === 'http://127.0.0.1:8082/healthz') {
          return new Response('ok', { status: 200 });
        }
        if (url === 'http://127.0.0.1:8082/synthesize') {
          return new Response(createTestWav(), { status: 200 });
        }
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );

    await ready();
    await flushMicrotasks();

    const executor = getExecutor();
    const session = createSession(bot, {
      content: '请只发一句语音',
      strippedContent: '请只发一句语音',
      state: {
        qqReplyTransport: {
          capabilitySnapshot: {
            canMultiline: true,
            canVoice: true,
            source: 'cached',
            refreshedAt: Date.now(),
          },
        },
      },
    });
    const context = {
      options: {
        conversation: createPluginConversation('conv-voice'),
        inputMessage: createExecutorInputMessage('请只发一句语音'),
        responseMessage: createNativeReplyResponse({
          decision: 'reply',
          outbound_messages: [{ type: 'voice', content: '收到。' }],
        }),
      },
    };

    const result = await executor?.(session, context);
    expect(typeof result).toBe('number');
    expect(bot.sendMessage).toHaveBeenCalledTimes(1);
    const voiceCalls = bot.sendMessage.mock.calls as any[][];
    expect(String(voiceCalls[0]?.[1] ?? '')).toContain('<audio src="data:audio/wav;base64,');
    expect(context.options.responseMessage).toBeNull();
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-voice' }),
      '（发送语音：收到。）',
    );
  });

  it.each([
    [{}, { language: 'zh', style: 'white' }],
    [{ voiceOutputLanguage: 'ja', voiceStyle: 'black' }, { language: 'ja', style: 'black' }],
  ])('synthesizes with the configured voice language and style %j', async (pluginConfig, expected) => {
    const synthesizeBodies: unknown[] = [];
    const { ready, getExecutor, bot } = createHarness({ pluginConfig });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === 'http://127.0.0.1:8082/healthz') return new Response('ok', { status: 200 });
        if (url === 'http://127.0.0.1:8082/synthesize') {
          synthesizeBodies.push(JSON.parse(String(init?.body)));
          return new Response(createTestWav(), { status: 200 });
        }
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );

    await ready();
    await flushMicrotasks();

    const session = createSession(bot, {
      content: '请只发一句语音',
      strippedContent: '请只发一句语音',
      state: {
        qqReplyTransport: {
          capabilitySnapshot: { canMultiline: true, canVoice: true, source: 'cached', refreshedAt: Date.now() },
        },
      },
    });
    await getExecutor()?.(session, {
      options: {
        conversation: createPluginConversation('conv-voice-settings'),
        inputMessage: createExecutorInputMessage('请只发一句语音'),
        responseMessage: createNativeReplyResponse({
          decision: 'reply',
          outbound_messages: [{ type: 'voice', content: '收到。' }],
        }),
      },
    });

    expect(synthesizeBodies).toEqual([expect.objectContaining({ text: '收到。', ...expected })]);
  });

  it('surfaces a natural failure message when an explicitly requested voice cannot be synthesized', async () => {
    const { ready, getExecutor, bot, chatluna } = createHarness();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === 'http://127.0.0.1:8082/healthz') {
          return new Response('ok', { status: 200 });
        }
        if (url === 'http://127.0.0.1:8082/synthesize') {
          return Response.json({ error: { code: 'TTS_BUSY' } }, { status: 503 });
        }
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );

    await ready();
    await flushMicrotasks();
    const session = createSession(bot, {
      content: '请只发一句语音',
      strippedContent: '请只发一句语音',
      state: {
        qqReplyTransport: {
          capabilitySnapshot: {
            canMultiline: true,
            canVoice: true,
            source: 'cached',
            refreshedAt: Date.now(),
          },
        },
      },
    });
    const context = {
      options: {
        conversation: createPluginConversation('conv-explicit-voice-failure'),
        inputMessage: createExecutorInputMessage('请只发一句语音'),
        responseMessage: createNativeReplyResponse({
          decision: 'reply',
          outbound_messages: [{ type: 'voice', content: '晚安。' }],
        }),
      },
    };

    await getExecutor()?.(session, context);

    expect(bot.sendMessage).toHaveBeenCalledTimes(1);
    expect(extractVisibleMessageText((bot.sendMessage.mock.calls as any[][])[0]?.[1]))
      .toBe('刚才的语音没合成出来（tts.synthesize，HTTP 503，error_code=TTS_BUSY）。');
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-explicit-voice-failure' }),
      '刚才的语音没合成出来（tts.synthesize，HTTP 503，error_code=TTS_BUSY）。',
    );
  });

  it('rejects corrupt synthesis bytes with a typed visible voice failure', async () => {
    const { ready, getExecutor, bot, chatluna } = createHarness();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === 'http://127.0.0.1:8082/healthz') {
          return new Response('ok', { status: 200 });
        }
        if (url === 'http://127.0.0.1:8082/synthesize') {
          return new Response(Uint8Array.from([1, 2, 3, 4]), { status: 200 });
        }
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );

    await ready();
    await flushMicrotasks();
    const session = createSession(bot, {
      content: '请只发一句语音',
      strippedContent: '请只发一句语音',
      state: {
        qqReplyTransport: {
          capabilitySnapshot: {
            canMultiline: true,
            canVoice: true,
            source: 'cached',
            refreshedAt: Date.now(),
          },
        },
      },
    });
    const context = {
      options: {
        conversation: createPluginConversation('conv-explicit-voice-invalid-wav'),
        inputMessage: createExecutorInputMessage('请只发一句语音'),
        responseMessage: createNativeReplyResponse({
          decision: 'reply',
          outbound_messages: [{ type: 'voice', content: '晚安。' }],
        }),
      },
    };

    await getExecutor()?.(session, context);

    expect(extractSentMessagePayloads(bot)).toEqual([
      '语音服务刚才返回的音频有问题（tts.synthesize_response）。',
    ]);
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-explicit-voice-invalid-wav' }),
      '语音服务刚才返回的音频有问题（tts.synthesize_response）。',
    );
  });

  it('explains the actual capability failure when an explicit voice request is unavailable before generation', async () => {
    const { ready, getExecutor, bot, chatluna } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();

    const session = createSession(bot, {
      content: '请只发一句语音',
      strippedContent: '请只发一句语音',
      state: {
        qqReplyTransport: {
          capabilitySnapshot: {
            canMultiline: true,
            canVoice: false,
            source: 'cached',
            refreshedAt: Date.now(),
            voiceFailure: {
              code: 'platform_record_unsupported',
              stage: 'platform_capability',
              operation: 'onebot.can_send_record',
            },
          },
        },
      },
    });
    const context = {
      options: {
        conversation: createPluginConversation('conv-explicit-voice-unavailable'),
        inputMessage: createExecutorInputMessage('请只发一句语音'),
        responseMessage: createNativeReplyResponse('我现在发不了语音。', { canVoice: true }),
      },
    };

    await getExecutor()?.(session, context);

    expect(extractSentMessagePayloads(bot)).toEqual([
      'QQ 这边现在不让我发语音（onebot.can_send_record=false）。',
    ]);
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-explicit-voice-unavailable' }),
      'QQ 这边现在不让我发语音（onebot.can_send_record=false）。',
    );
  });

  it.each([
    [
      'text-only',
      {
        decision: 'reply' as const,
        outbound_messages: [{ type: 'message' as const, content: '晚安。' }],
      },
    ],
    [
      'no_reply',
      {
        decision: 'no_reply' as const,
        outbound_messages: null,
      },
    ],
  ])('rejects native chat %s when voice was explicitly requested', async (label, reply) => {
    const { ready, getExecutor, bot, chatluna } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();
    const session = createSession(bot, {
      content: '请只发一句语音',
      strippedContent: '请只发一句语音',
      state: {
        qqReplyTransport: {
          capabilitySnapshot: {
            canMultiline: true,
            canVoice: true,
            source: 'cached',
            refreshedAt: Date.now(),
          },
        },
      },
    });
    const context = {
      options: {
        conversation: createPluginConversation(`conv-explicit-voice-${label}`),
        inputMessage: createExecutorInputMessage('请只发一句语音', 'native_chat_json_schema'),
        responseMessage: createNativeReplyResponse(reply, { canVoice: true }),
      },
    };

    await getExecutor()?.(session, context);

    expect(extractSentMessagePayloads(bot)).toEqual([
      '我刚才漏了语音。你再叫我一次，我重新发。',
    ]);
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: `conv-explicit-voice-${label}` }),
      '我刚才漏了语音。你再叫我一次，我重新发。',
    );
    expect(context.options.responseMessage).toBeNull();
  });

  it('rejects a CHAT_REPLY_V1 text reply when voice was explicitly requested', async () => {
    const { ready, getExecutor, bot } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();
    const session = createSession(bot, {
      content: '请只发一句语音',
      strippedContent: '请只发一句语音',
      state: {
        qqReplyTransport: {
          capabilitySnapshot: {
            canMultiline: true,
            canVoice: true,
            source: 'cached',
            refreshedAt: Date.now(),
          },
        },
      },
    });
    const context = {
      options: {
        conversation: createPluginConversation('conv-explicit-voice-chat-reply-v1'),
        inputMessage: createExecutorInputMessage('请只发一句语音', 'chat_reply_v1'),
        responseMessage: createChatReplyV1Response('晚安。', 'abc12345'),
      },
    };

    await getExecutor()?.(session, context);

    expect(extractSentMessagePayloads(bot)).toEqual([
      '我刚才漏了语音。你再叫我一次，我重新发。',
    ]);
    expect(context.options.responseMessage).toBeNull();
  });

  it('preserves independent text when a valid mixed voice plan reaches an unavailable transport', async () => {
    vi.useFakeTimers();
    const { ready, getExecutor, bot, chatluna } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();
    const session = createSession(bot, {
      content: '用语音总结，链接发文字',
      strippedContent: '用语音总结，链接发文字',
      state: {
        qqReplyTransport: {
          capabilitySnapshot: {
            canMultiline: true,
            canVoice: false,
            source: 'cached',
            refreshedAt: Date.now(),
            voiceFailure: {
              code: 'platform_record_unsupported',
              stage: 'platform_capability',
              operation: 'onebot.can_send_record',
            },
          },
        },
      },
    });
    const context = {
      options: {
        conversation: createPluginConversation('conv-mixed-voice-unavailable'),
        inputMessage: createExecutorInputMessage('用语音总结，链接发文字'),
        responseMessage: createNativeReplyResponse({
          decision: 'reply',
          outbound_messages: [
            { type: 'voice', content: '这是语音总结。' },
            { type: 'message', content: '资料链接：https://example.com/result' },
          ],
        }, { canVoice: true }),
      },
    };

    const pending = getExecutor()?.(session, context);
    await vi.runAllTimersAsync();
    await pending;

    expect(extractSentMessagePayloads(bot)).toEqual([
      '资料链接：https://example.com/result',
      'QQ 这边现在不让我发语音（onebot.can_send_record=false）。',
    ]);
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-mixed-voice-unavailable' }),
      '资料链接：https://example.com/result\nQQ 这边现在不让我发语音（onebot.can_send_record=false）。',
    );
  });

  it('sends native text before the singleton voice slot and quotes only the first text', async () => {
    vi.useFakeTimers();
    const { ready, getExecutor, bot } = createHarness();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === 'http://127.0.0.1:8082/healthz') {
          return new Response('ok', { status: 200 });
        }
        if (url === 'http://127.0.0.1:8082/synthesize') {
          return new Response(createTestWav(), { status: 200 });
        }
        return new Response('ok', { status: 200 });
      }),
    );

    await ready();
    await flushMicrotasks();

    const executor = getExecutor();
    const quoteSpy = vi.spyOn(ReplyRuntime.prototype, 'consumeFirstReplyQuote');
    quoteSpy.mockImplementationOnce(() => 'msg-b').mockImplementationOnce(() => null);

    try {
      const session = createSession(bot, {
        userId: 'u2',
        content: '用语音说收到，再补一句',
        strippedContent: '用语音说收到，再补一句',
        messageId: 'msg-b',
        state: {
          qqReplyTransport: {
            capabilitySnapshot: {
              canMultiline: true,
              canVoice: true,
              source: 'cached',
              refreshedAt: Date.now(),
            },
          },
        },
      });
      const context = {
        options: {
          conversation: createPluginConversation('conv-quote-voice'),
          inputMessage: createExecutorInputMessage('用语音说收到，再补一句'),
          responseMessage: createNativeReplyResponse({
            decision: 'reply',
            outbound_messages: [
              { type: 'voice', content: '收到。' },
              { type: 'message', content: '第二句' },
            ],
          }),
        },
      };

      const pending = executor?.(session, context);
      await vi.runAllTimersAsync();
      await pending;

      const calls = bot.sendMessage.mock.calls as any[][];
      expect(calls).toHaveLength(2);
      expect(calls[0]?.[1]).toEqual([
        expect.objectContaining({ type: 'quote', attrs: expect.objectContaining({ id: 'msg-b' }) }),
        expect.objectContaining({ type: 'text', attrs: expect.objectContaining({ content: '第二句' }) }),
      ]);
      expect(String(calls[1]?.[1] ?? '')).toContain('audio');
    } finally {
      quoteSpy.mockRestore();
    }
  });

  it('turns an explicit voice intent into a natural capability notice when transport is unavailable', async () => {
    const { ready, getExecutor, bot, chatluna } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();

    const executor = getExecutor();
    const session = createSession(bot, {
      content: '请只发一句语音',
      strippedContent: '请只发一句语音',
      state: {
        qqReplyTransport: {
          capabilitySnapshot: {
            canMultiline: true,
            canVoice: false,
            source: 'cached',
            refreshedAt: Date.now(),
          },
        },
      },
    });
    const context = {
      options: {
        conversation: createPluginConversation('conv-voice-fallback'),
        inputMessage: createExecutorInputMessage('请只发一句语音'),
        responseMessage: createNativeReplyResponse({
          decision: 'reply',
          outbound_messages: [{ type: 'voice', content: '收到。' }],
        }),
      },
    };

    await expect(executor?.(session, context)).resolves.toBeTypeOf('number');
    expect(extractSentMessagePayloads(bot)).toEqual([
      '语音服务还没准备好，过一会儿再叫我试试。',
    ]);
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-voice-fallback' }),
      '语音服务还没准备好，过一会儿再叫我试试。',
    );
    expect(loggerMocks.error.mock.calls.some(([message]) =>
      String(message).includes('reply plan executor suppressed structured model failure'))).toBe(false);
  });
});
