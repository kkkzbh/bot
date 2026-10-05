import './fixtures/setup.js';
import { describe, expect, it, vi } from 'vitest';
import { hasStructuredFailureLog, loggerMocks } from './fixtures/setup.js';
import { createHarness } from './fixtures/harness.js';
import { createExecutorInputMessage, createPluginConversation, createRawReplyResponse, createNativeReplyResponse, createSession, extractSentMessagePayloads, flushMicrotasks } from './fixtures/messages.js';
import {
  nativeStructuredReplyEnvelope
} from './fixtures/structured-reply.js';

describe('reply transport / errors', () => {
  it('surfaces history normalization failures after send without sending a second user-visible reply', async () => {
    const { ready, getExecutor, bot } = createHarness({
      reconcileDeliveredHistoryImpl: async () => {
        throw new Error('research reply history normalization failed: latest message missing (conv-broken)');
      },
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();

    const executor = getExecutor();
    const session = createSession(bot, {
      content: '普通聊聊',
      strippedContent: '普通聊聊',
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
        conversation: createPluginConversation('conv-broken'),
        inputMessage: createExecutorInputMessage('普通聊聊'),
        responseMessage: createNativeReplyResponse('收到'),
      },
    };

    await expect(executor?.(session, context)).rejects.toThrow(
      'research reply history normalization failed: latest message missing (conv-broken)',
    );
    expect(extractSentMessagePayloads(bot)).toEqual(['收到']);
    expect(context.options.responseMessage).toBeNull();
  });

  it('silently suppresses plain-text outputs and logs the invalid JSON classification', async () => {
    const { ready, getExecutor, bot, chatluna } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();

    const executor = getExecutor();
    const session = createSession(bot, {
      content: '发个表情包',
      strippedContent: '发个表情包',
      messageId: 'msg-invalid-json',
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
        conversation: createPluginConversation('conv-rerun'),
        inputMessage: createExecutorInputMessage('发个表情包'),
        responseMessage: createRawReplyResponse('模型直接说了一句普通文本'),
      },
    };

    const result = await executor?.(session, context);
    expect(typeof result).toBe('number');
    expect(bot.sendMessage).not.toHaveBeenCalled();
    expect(context.options.responseMessage).toBeNull();
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-rerun' }),
      '',
    );
    expect(loggerMocks.warn.mock.calls.some(([message]) => String(message).includes('reply-plan-debug'))).toBe(false);
    expect(
      hasStructuredFailureLog({
        conversationId: 'conv-rerun',
        messageId: 'msg-invalid-json',
        failureKind: 'invalid_structured_json',
      }),
    ).toBe(true);
  });

  it('cleans the saved raw AI tail when CHAT_REPLY_V1 models answer in plain text', async () => {
    const { ready, getExecutor, bot, chatluna } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();

    const executor = getExecutor();
    const session = createSession(bot, {
      content: '祥 评价一下刘若希',
      strippedContent: '祥 评价一下刘若希',
      messageId: 'msg-chat-reply-v1-plain-text',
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
        conversation: createPluginConversation('conv-chat-reply-v1-plain-text'),
        inputMessage: {
          content: '祥 评价一下刘若希',
          additional_kwargs: {
            qqbot_final_response_contract: {
              protocol: 'chat_reply_v1',
            },
          },
        },
        responseMessage: createRawReplyResponse('我印象里没见过这个人。附件记录里倒是有她的几张图片，但没跟她说过话，无从评价。'),
      },
    };

    const result = await executor?.(session, context);

    expect(typeof result).toBe('number');
    expect(bot.sendMessage).not.toHaveBeenCalled();
    expect(context.options.responseMessage).toBeNull();
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-chat-reply-v1-plain-text' }),
      '',
    );
    expect(
      hasStructuredFailureLog({
        conversationId: 'conv-chat-reply-v1-plain-text',
        messageId: 'msg-chat-reply-v1-plain-text',
        failureKind: 'invalid_text_protocol',
      }),
    ).toBe(true);
  });

  it('silently stops when the model output is empty and only logs to koishi', async () => {
    const { ready, getExecutor, bot } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();

    const executor = getExecutor();
    const session = createSession(bot, {
      content: '发个表情包',
      strippedContent: '发个表情包',
      messageId: 'msg-empty-output',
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
        conversation: createPluginConversation('conv-empty-model-output'),
        inputMessage: createExecutorInputMessage('发个表情包'),
        responseMessage: createRawReplyResponse('   ', {
          requestMode: 'chat_completions',
          providerOutputTokens: 46,
        }),
      },
    };

    const result = await executor?.(session, context);
    expect(typeof result).toBe('number');
    expect(bot.sendMessage).not.toHaveBeenCalled();
    expect(context.options.responseMessage).toBeNull();
    expect(
      hasStructuredFailureLog({
        conversationId: 'conv-empty-model-output',
        messageId: 'msg-empty-output',
        failureKind: 'provider_empty_finish',
        requestMode: 'chat_completions',
        providerOutputTokens: '46',
      }),
    ).toBe(true);
  });

  it('silently suppresses fenced json outputs and logs the invalid JSON classification', async () => {
    const { ready, getExecutor, bot } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();

    const executor = getExecutor();
    const session = createSession(bot, {
      content: '发个表情包',
      strippedContent: '发个表情包',
      messageId: 'msg-fenced-json',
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
        conversation: createPluginConversation('conv-fenced-json'),
        inputMessage: createExecutorInputMessage('发个表情包'),
        responseMessage: createRawReplyResponse(
          ['```json', '{"decision":"reply","outbound_messages":[{"type":"message","content":"收到"}]}', '```'].join('\n'),
        ),
      },
    };

    const result = await executor?.(session, context);
    expect(typeof result).toBe('number');
    expect(bot.sendMessage).not.toHaveBeenCalled();
    expect(context.options.responseMessage).toBeNull();
    expect(
      hasStructuredFailureLog({
        conversationId: 'conv-fenced-json',
        messageId: 'msg-fenced-json',
        failureKind: 'invalid_structured_json',
      }),
    ).toBe(true);
  });

  it('silently suppresses schema-invalid JSON outputs and logs the schema classification', async () => {
    const { ready, getExecutor, bot } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();

    const executor = getExecutor();
    const session = createSession(bot, {
      content: '发个表情包',
      strippedContent: '发个表情包',
      messageId: 'msg-invalid-schema',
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
        conversation: createPluginConversation('conv-invalid-schema'),
        inputMessage: createExecutorInputMessage('发个表情包'),
        responseMessage: createRawReplyResponse(
          JSON.stringify(nativeStructuredReplyEnvelope({
            decision: 'reply',
            outbound_messages: [{ type: 'message', content: '收到', mentions: ['u1'] }],
          })),
        ),
      },
    };

    const result = await executor?.(session, context);
    expect(typeof result).toBe('number');
    expect(bot.sendMessage).not.toHaveBeenCalled();
    expect(context.options.responseMessage).toBeNull();
    expect(
      hasStructuredFailureLog({
        conversationId: 'conv-invalid-schema',
        messageId: 'msg-invalid-schema',
        failureKind: 'invalid_structured_schema',
      }),
    ).toBe(true);
  });
});
