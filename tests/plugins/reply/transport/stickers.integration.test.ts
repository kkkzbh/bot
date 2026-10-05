import './fixtures/setup.js';
import { describe, expect, it, vi } from 'vitest';
import { ReplyRuntime } from '../../../../src/plugins/reply/runtime/index.js';
import { loggerMocks } from './fixtures/setup.js';
import { createHarness } from './fixtures/harness.js';
import { createExecutorInputMessage, createPluginConversation, createNativeReplyResponse, createSession, createStickerState, createTestWav, extractSentMessagePayloads, extractVisibleMessageText, flushMicrotasks } from './fixtures/messages.js';

describe('reply transport / stickers', () => {
  it('executes sticker actions and preserves sticker history text', async () => {
    vi.useFakeTimers();
    const { ready, getExecutor, bot, chatluna } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();

    const executor = getExecutor();
    const session = createSession(bot, {
      content: '配一个表情包',
      strippedContent: '配一个表情包',
      state: {
        qqReplyTransport: {
          capabilitySnapshot: {
            canMultiline: true,
            canVoice: false,
            source: 'cached',
            refreshedAt: Date.now(),
          },
        },
        qqSticker: createStickerState(),
      },
    });
    const context = {
      options: {
        conversation: createPluginConversation('conv-sticker'),
        inputMessage: createExecutorInputMessage('配一个表情包'),
        responseMessage: createNativeReplyResponse({
          decision: 'reply',
          outbound_messages: [
            { type: 'message', content: '……随你' },
            { type: 'meme', content: '无语地看对方一眼' },
          ],
        }),
      },
    };

    const pending = executor?.(session, context);
    await vi.runAllTimersAsync();
    const result = await pending;
    expect(typeof result).toBe('number');
    expect(bot.sendMessage).toHaveBeenCalledTimes(2);
    const stickerCalls = bot.sendMessage.mock.calls as any[][];
    expect(extractVisibleMessageText(stickerCalls[0]?.[1])).toBe('……随你');
    expect(String(stickerCalls[1]?.[1] ?? '')).toContain('<img src="data:image/png;base64,');
    expect(context.options.responseMessage).toBeNull();
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-sticker' }),
      '……随你\n（发送表情包：无语少女）',
    );
  });

  it('closes an explicit sticker-only request when no catalog entry matches', async () => {
    const { ready, getExecutor, bot, chatluna } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();
    const session = createSession(bot, {
      content: '发个表情包',
      strippedContent: '发个表情包',
      state: {
        qqReplyTransport: {
          capabilitySnapshot: {
            canMultiline: true,
            canVoice: false,
            source: 'cached',
            refreshedAt: Date.now(),
          },
        },
        qqSticker: createStickerState(),
      },
    });
    const context = {
      options: {
        conversation: createPluginConversation('conv-sticker-no-match'),
        inputMessage: createExecutorInputMessage('发个表情包'),
        responseMessage: createNativeReplyResponse({
          decision: 'reply',
          outbound_messages: [{ type: 'meme', content: '宇宙飞船起飞庆祝' }],
        }),
      },
    };

    await getExecutor()?.(session, context);

    expect(extractSentMessagePayloads(bot)).toEqual(['这次没找到合适的表情，我先不乱发。']);
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-sticker-no-match' }),
      '这次没找到合适的表情，我先不乱发。',
    );
  });

  it('explains an explicit sticker request when the sticker catalog is unavailable', async () => {
    const { ready, getExecutor, bot, chatluna } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();
    const session = createSession(bot, {
      content: '发个表情包',
      strippedContent: '发个表情包',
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
        conversation: createPluginConversation('conv-sticker-unavailable'),
        inputMessage: createExecutorInputMessage('发个表情包'),
        responseMessage: createNativeReplyResponse({
          decision: 'reply',
          outbound_messages: [{ type: 'meme', content: '开心庆祝' }],
        }),
      },
    };

    await getExecutor()?.(session, context);

    expect(extractSentMessagePayloads(bot)).toEqual(['这次没找到合适的表情，我先不乱发。']);
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-sticker-unavailable' }),
      '这次没找到合适的表情，我先不乱发。',
    );
  });

  it('continues to a requested sticker after an explicit voice send is rejected', async () => {
    vi.useFakeTimers();
    const { ready, getExecutor, bot, chatluna, database } = createHarness();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === 'http://127.0.0.1:8082/healthz') return new Response('ok', { status: 200 });
        if (url === 'http://127.0.0.1:8082/synthesize') return new Response(createTestWav(), { status: 200 });
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );
    let rejectedVoice = false;
    const sendMessage = vi.fn(async (_channelId: string, content: unknown) => {
      if (!rejectedVoice && extractVisibleMessageText(content).includes('<audio')) {
        rejectedVoice = true;
        throw Object.assign(new Error('Error with request send_group_msg, retcode: 1001'), { code: 1001 });
      }
      return ['msg-id'];
    });
    bot.sendMessage = sendMessage as typeof bot.sendMessage;

    await ready();
    await flushMicrotasks();
    const session = createSession(bot, {
      content: '请发一条语音，再发个表情包',
      strippedContent: '请发一条语音，再发个表情包',
      state: {
        qqReplyTransport: {
          capabilitySnapshot: {
            canMultiline: true,
            canVoice: true,
            source: 'cached',
            refreshedAt: Date.now(),
          },
        },
        qqSticker: createStickerState(),
      },
    });
    const context = {
      options: {
        conversation: createPluginConversation('conv-voice-failure-then-sticker'),
        inputMessage: createExecutorInputMessage('请发一条语音，再发个表情包'),
        responseMessage: createNativeReplyResponse({
          decision: 'reply',
          outbound_messages: [
            { type: 'voice', content: '收到。' },
            { type: 'meme', content: '无语' },
          ],
        }),
      },
    };

    const pending = getExecutor()?.(session, context);
    await vi.runAllTimersAsync();
    await pending;

    const calls = sendMessage.mock.calls as any[][];
    expect(calls).toHaveLength(3);
    expect(extractVisibleMessageText(calls[1]?.[1])).toBe(
      '语音发出去时被 QQ 拒绝了（onebot.send_record，retcode=1001）。',
    );
    expect(String(calls[2]?.[1] ?? '')).toContain('<img src="data:image/png;base64,');
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-voice-failure-then-sticker' }),
      '语音发出去时被 QQ 拒绝了（onebot.send_record，retcode=1001）。\n（发送表情包：无语少女）',
    );
    expect(database.set).not.toHaveBeenCalledWith(
      'reply_delivery_checkpoint',
      expect.anything(),
      expect.objectContaining({ state: 'outcome_unknown' }),
    );
  });

  it('does not send a fallback when explicit voice delivery times out with an unknown outcome', async () => {
    const { ready, getExecutor, bot, chatluna, database } = createHarness();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === 'http://127.0.0.1:8082/healthz') return new Response('ok', { status: 200 });
        if (url === 'http://127.0.0.1:8082/synthesize') return new Response(createTestWav(), { status: 200 });
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );
    const sendMessage = vi.fn(async (_channelId: string, content: unknown) => {
      if (extractVisibleMessageText(content).includes('<audio')) {
        throw Object.assign(new Error('send_group_msg timed out after dispatch'), { code: 'ETIMEDOUT' });
      }
      return ['unexpected-message-id'];
    });
    bot.sendMessage = sendMessage as typeof bot.sendMessage;

    await ready();
    await flushMicrotasks();
    const session = createSession(bot, {
      content: '请发一条语音，再发个表情包',
      strippedContent: '请发一条语音，再发个表情包',
      state: {
        qqReplyTransport: {
          capabilitySnapshot: {
            canMultiline: true,
            canVoice: true,
            source: 'cached',
            refreshedAt: Date.now(),
          },
        },
        qqSticker: createStickerState(),
      },
    });
    const context = {
      options: {
        conversation: createPluginConversation('conv-voice-timeout'),
        inputMessage: createExecutorInputMessage('请发一条语音，再发个表情包'),
        responseMessage: createNativeReplyResponse({
          decision: 'reply',
          outbound_messages: [
            { type: 'voice', content: '收到。' },
            { type: 'meme', content: '无语' },
          ],
        }),
      },
    };

    await getExecutor()?.(session, context);

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-voice-timeout' }),
      '',
    );
    expect(database.set).toHaveBeenCalledWith(
      'reply_delivery_checkpoint',
      expect.anything(),
      expect.objectContaining({
        state: 'outcome_unknown',
        deliveryOutcomeUnknown: true,
      }),
    );
  });

  it('quotes the first sticker segment when the runtime exposes a first-reply quote target', async () => {
    const { ready, getExecutor, bot } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();

    const executor = getExecutor();
    const quoteSpy = vi.spyOn(ReplyRuntime.prototype, 'consumeFirstReplyQuote').mockReturnValueOnce('msg-b');

    try {
      const session = createSession(bot, {
        userId: 'u2',
        content: '发个表情包',
        strippedContent: '发个表情包',
        messageId: 'msg-b',
        state: {
          qqReplyTransport: {
            capabilitySnapshot: {
              canMultiline: true,
              canVoice: false,
              source: 'cached',
              refreshedAt: Date.now(),
            },
          },
          qqSticker: createStickerState(),
        },
      });
      const context = {
        options: {
          conversation: createPluginConversation('conv-quote-sticker'),
          inputMessage: createExecutorInputMessage('发个表情包'),
          responseMessage: createNativeReplyResponse({
            decision: 'reply',
            outbound_messages: [{ type: 'meme', content: '无语地看对方一眼' }],
          }),
        },
      };

      await executor?.(session, context);

      const calls = bot.sendMessage.mock.calls as any[][];
      expect(calls).toHaveLength(1);
      expect(calls[0]?.[1]).toEqual([
        expect.objectContaining({ type: 'quote', attrs: expect.objectContaining({ id: 'msg-b' }) }),
        expect.objectContaining({ type: 'img' }),
      ]);
    } finally {
      quoteSpy.mockRestore();
    }
  });

  it('preserves text and explains an explicit sticker intent when no sticker transport is available', async () => {
    vi.useFakeTimers();
    const { ready, getExecutor, bot, chatluna } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();

    const executor = getExecutor();
    const session = createSession(bot, {
      content: '配一个表情包',
      strippedContent: '配一个表情包',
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
        conversation: createPluginConversation('conv-sticker-drop'),
        inputMessage: createExecutorInputMessage('配一个表情包'),
        responseMessage: createNativeReplyResponse({
          decision: 'reply',
          outbound_messages: [
            { type: 'message', content: '还是先说正事。' },
            { type: 'meme', content: '无语地看对方一眼' },
          ],
        }),
      },
    };

    const pending = executor?.(session, context);
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toBeTypeOf('number');
    expect(extractSentMessagePayloads(bot)).toEqual([
      '还是先说正事',
      '这次没找到合适的表情，我先不乱发。',
    ]);
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-sticker-drop' }),
      '还是先说正事\n这次没找到合适的表情，我先不乱发。',
    );
    expect(loggerMocks.error.mock.calls.some(([message]) =>
      String(message).includes('reply plan executor suppressed structured model failure'))).toBe(false);
  });
});
