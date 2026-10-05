import './fixtures/setup.js';
import { describe, expect, it, vi } from 'vitest';
import { ReplyRuntime } from '../../../../src/plugins/reply/runtime/index.js';
import { ReplyFinalizerRequestRegistry, ReplyFinalizerTool } from '../../../../src/plugins/reply/finalizer/tool.js';
import { loggerMocks } from './fixtures/setup.js';
import { createHarness } from './fixtures/harness.js';
import { createChatReplyV1Response, createExecutorInputMessage, createPluginConversation, createRawChatReplyV1Response, createNativeReplyResponse, createSession, extractSentMessagePayloads, extractVisibleMessageText, flushMicrotasks } from './fixtures/messages.js';

describe('reply transport / text', () => {
  it.each(['text', 'tool'])('delivers private %s replies as chat lines and preserves explicit blocks', async (mode) => {
    const { ready, getExecutor, bot, chatluna, ctx } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));
    vi.useFakeTimers();
    await ready();
    await flushMicrotasks();

    const chat = '我查到了\n先看这里';
    const block = '第一项：牛奶\n第二项：面包';
    let content = chat;
    if (mode === 'tool') {
      const registry = new ReplyFinalizerRequestRegistry();
      registry.begin('request-lines', {
        canVoice: false, canMeme: false, explicitVoiceRequested: false,
        explicitMemeRequested: false, hasImageAssetRef: () => false,
      });
      content = await new ReplyFinalizerTool(registry).invoke({ result: {
        decision: 'reply',
        messages: [{ type: 'message', content: chat }, { type: 'structured_block', content: block }],
        voice_message: null, meme_message: null,
      } }, { configurable: { agentContext: { kind: 'main', requestId: 'request-lines' } } } as never);
    }
    const session = createSession(bot, {
      content: '帮我看看清单', isDirect: true, channelId: 'private:u1', guildId: undefined,
      state: { qqReplyTransport: { capabilitySnapshot: {
        canMultiline: true, canVoice: false, source: 'cached', refreshedAt: Date.now(),
      } } },
    });
    const pending = getExecutor()?.(session, { options: {
      conversation: createPluginConversation('conv-private-lines'),
      inputMessage: createExecutorInputMessage('帮我看看清单', 'chat_reply_v1'),
      finalResponseMessage: { content },
    } });
    await vi.runAllTimersAsync();
    await pending;

    const expected = mode === 'tool' ? ['我查到了', '先看这里', block] : ['我查到了', '先看这里'];
    expect(extractSentMessagePayloads(bot)).toEqual(expected);
    expect(bot.sendMessage.mock.calls.map((call: unknown[]) => call[0])).toEqual(expected.map(() => 'private:u1'));
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-private-lines' }), expected.join('\n'),
    );
    expect(ctx.emit).toHaveBeenCalledWith('qqbot/reply-delivered', expect.objectContaining({
      conversationKey: `onebot:${bot.selfId}:private:u1`, speakerIds: [session.userId], text: expected.join('\n'),
    }));
  });

  it('executes a text structured reply through the executor and normalizes the tail to visible history', async () => {
    const { ready, getExecutor, bot, chatluna } = createHarness();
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
        conversation: createPluginConversation('conv-text'),
        inputMessage: createExecutorInputMessage('普通聊聊'),
        responseMessage: createNativeReplyResponse('今晚先这样吧'),
      },
    };

    const result = await executor?.(session, context);
    expect(typeof result).toBe('number');
    expect(extractSentMessagePayloads(bot)).toEqual(['今晚先这样吧']);
    expect(context.options.responseMessage).toBeNull();
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-text' }),
      '今晚先这样吧',
    );
  });

  it('rejects executor contexts without the prompt compiler output contract', async () => {
    const { ready, getExecutor, bot } = createHarness();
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
        conversation: createPluginConversation('conv-missing-contract'),
        inputMessage: { content: '普通聊聊', additional_kwargs: {} },
        responseMessage: createNativeReplyResponse('今晚先这样吧'),
      },
    };

    await expect(executor?.(session, context)).rejects.toThrow(
      'reply executor requires inputMessage with qqbot_final_response_contract.protocol.',
    );
    expect(bot.sendMessage).not.toHaveBeenCalled();
  });

  it('stores CHAT_REPLY_V1 assistant history as visible text after executor delivery', async () => {
    const { ready, getExecutor, bot, chatluna } = createHarness();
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
        conversation: createPluginConversation('conv-chat-reply-v1'),
        inputMessage: {
          content: '普通聊聊',
          additional_kwargs: {
            qqbot_final_response_contract: {
              protocol: 'chat_reply_v1',
            },
          },
        },
        responseMessage: {
          content: [
            'CHAT_REPLY_V1 abc12345',
            'DECISION reply',
            'BEGIN message',
            '|今晚先这样吧',
            'END',
            'DONE abc12345',
          ].join('\n'),
          additional_kwargs: {},
        },
      },
    };

    const result = await executor?.(session, context);
    expect(typeof result).toBe('number');
    expect(extractSentMessagePayloads(bot)).toEqual(['今晚先这样吧']);
    expect(context.options.responseMessage).toBeNull();
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-chat-reply-v1' }),
      '今晚先这样吧',
    );
  });

  it('stores CHAT_REPLY_V1 assistant history as visible text across five consecutive executor turns', async () => {
    const { ready, getExecutor, bot, chatluna } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));
    vi.useFakeTimers();

    await ready();
    await flushMicrotasks();

    const executor = getExecutor();
    const turnResponses = [
      {
        visible: '第 1 轮回复',
        response: createChatReplyV1Response('第 1 轮回复', 'abc12341'),
      },
      {
        visible: '第 2 轮回复',
        response: createChatReplyV1Response('第 2 轮回复', 'abc12342'),
      },
      {
        sent: [
          '篮球……国一？',
          '这问题问得没头没脑的 我对篮球没什么兴趣，也不清楚你指的是哪个所谓"国一"',
          '如果你是想讨论体育话题，建议你找别人 不过如果是和音乐或演出相关的事，我倒可以听听',
        ],
        visible: [
          '篮球……国一？',
          '这问题问得没头没脑的 我对篮球没什么兴趣，也不清楚你指的是哪个所谓"国一"',
          '如果你是想讨论体育话题，建议你找别人 不过如果是和音乐或演出相关的事，我倒可以听听',
        ].join('\n'),
        response: createRawChatReplyV1Response([
          'CHAT_REPLY_V1 history',
          'DECISION reply',
          'BEGIN message',
          '|篮球……国一？',
          '|',
          '|这问题问得没头没脑的。我对篮球没什么兴趣，也不清楚你指的是哪个所谓"国一"。',
          '|',
          '|如果你是想讨论体育话题，建议你找别人。不过如果是和音乐或演出相关的事，我倒可以听听。',
          'END',
          'DONE history',
        ]),
      },
      {
        visible: '第 4 轮回复',
        response: createChatReplyV1Response('第 4 轮回复', 'abc12344'),
      },
      {
        visible: '第 5 轮回复',
        response: createChatReplyV1Response('第 5 轮回复', 'abc12345'),
      },
    ];

    for (let turn = 1; turn <= 5; turn += 1) {
      const current = turnResponses[turn - 1]!;
      const session = createSession(bot, {
        content: `第 ${turn} 轮用户消息`,
        strippedContent: `第 ${turn} 轮用户消息`,
        messageId: `msg-${turn}`,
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
          conversation: createPluginConversation('conv-five-executor-chat-reply-v1-turns'),
          inputMessage: {
            content: `第 ${turn} 轮用户消息`,
            additional_kwargs: {
              qqbot_final_response_contract: {
                protocol: 'chat_reply_v1',
              },
            },
          },
          responseMessage: current.response,
        },
      };

      const pending = executor?.(session, context);
      await vi.runAllTimersAsync();
      const result = await pending;
      expect(typeof result).toBe('number');
      expect(context.options.responseMessage).toBeNull();
    }

    expect(extractSentMessagePayloads(bot)).toEqual(turnResponses.flatMap((turn) => turn.sent ?? [turn.visible]));
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledTimes(5);
    for (let turn = 1; turn <= 5; turn += 1) {
      expect(chatluna.reconcileDeliveredHistory).toHaveBeenNthCalledWith(
        turn,
        expect.objectContaining({ conversationId: 'conv-five-executor-chat-reply-v1-turns' }),
        turnResponses[turn - 1]!.visible,
      );
    }
    expect(loggerMocks.error.mock.calls.some(([message]) => String(message).includes('reply plan executor suppressed structured model failure'))).toBe(false);
  });

  it('stops chatluna fallback when onebot rpc transport is unavailable during executor send', async () => {
    const { ready, getExecutor, bot, chatluna } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();

    const executor = getExecutor();
    bot.sendMessage.mockRejectedValueOnce(new TypeError('this._request is not a function'));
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
        conversation: createPluginConversation('conv-transport-down'),
        inputMessage: createExecutorInputMessage('普通聊聊'),
        responseMessage: createNativeReplyResponse('今晚先这样吧'),
      },
    };

    const result = await executor?.(session, context);
    expect(result).toBe(1);
    expect(bot.sendMessage).toHaveBeenCalledTimes(1);
    expect(context.options.responseMessage).toBeNull();
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'conv-transport-down',
        requestId: expect.stringMatching(/^qqreply:/u),
      }),
      '',
    );
    expect(
      loggerMocks.warn.mock.calls.some(([message]) =>
        String(message).includes('reply plan delivery skipped because onebot rpc transport is unavailable'),
      ),
    ).toBe(true);
  });

  it('stops chatluna fallback when the first onebot send fails before delivery', async () => {
    const { ready, getExecutor, bot, chatluna } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();

    const executor = getExecutor();
    bot.sendMessage.mockRejectedValueOnce(new Error('ordinary onebot send failure'));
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
        conversation: createPluginConversation('conv-send-failed-before-delivery'),
        inputMessage: createExecutorInputMessage('普通聊聊'),
        responseMessage: createNativeReplyResponse('今晚先这样吧'),
      },
    };

    const result = await executor?.(session, context);
    expect(result).toBe(1);
    expect(bot.sendMessage).toHaveBeenCalledTimes(1);
    expect(context.options.responseMessage).toBeNull();
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-send-failed-before-delivery' }),
      '',
    );
    expect(
      loggerMocks.warn.mock.calls.some(([message]) =>
        String(message).includes('reply plan delivery outcome is unknown'),
      ),
    ).toBe(true);
  });

  it('executes an inline mention structured reply through the executor as one atomic mention message', async () => {
    const { ready, getExecutor, bot, chatluna } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();

    const executor = getExecutor();
    bot.internal.getGroupMemberList.mockResolvedValueOnce([
      { user_id: 123456, card: '小祥', nickname: '小祥' },
    ]);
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
        conversation: createPluginConversation('conv-mention'),
        inputMessage: createExecutorInputMessage('普通聊聊'),
        responseMessage: createNativeReplyResponse({
          decision: 'reply',
          outbound_messages: [
            {
              type: 'message',
              content: '@小祥 先问下这件事。',
            },
          ],
        }),
      },
    };

    const result = await executor?.(session, context);
    expect(typeof result).toBe('number');
    expect(bot.sendMessage).toHaveBeenCalledTimes(1);
    const calls = bot.sendMessage.mock.calls as any[][];
    expect(calls[0]?.[1]).toEqual([
      expect.objectContaining({ type: 'at', attrs: expect.objectContaining({ id: '123456' }) }),
      expect.objectContaining({ type: 'text', attrs: expect.objectContaining({ content: ' 先问下这件事' }) }),
    ]);
    expect(context.options.responseMessage).toBeNull();
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-mention' }),
      '先问下这件事',
    );
  });

  it('keeps unresolved inline mention text instead of fabricating an at segment', async () => {
    const { ready, getExecutor, bot, chatluna } = createHarness();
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
        conversation: createPluginConversation('conv-handwritten-mention'),
        inputMessage: createExecutorInputMessage('普通聊聊'),
        responseMessage: createNativeReplyResponse({
          decision: 'reply',
          outbound_messages: [
            {
              type: 'message',
              content: '@小祥 先问下这件事。',
            },
          ],
        }),
      },
    };

    const result = await executor?.(session, context);
    expect(typeof result).toBe('number');
    expect(bot.sendMessage).toHaveBeenCalledTimes(1);
    const calls = bot.sendMessage.mock.calls as any[][];
    expect(extractVisibleMessageText(calls[0]?.[1])).toBe('@小祥 先问下这件事');
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-handwritten-mention' }),
      '@小祥 先问下这件事',
    );
  });

  it('strips platform mention control tags without creating at segments', async () => {
    const { ready, getExecutor, bot, chatluna } = createHarness();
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
        conversation: createPluginConversation('conv-mention-only'),
        inputMessage: createExecutorInputMessage('普通聊聊'),
        responseMessage: createNativeReplyResponse({
          decision: 'reply',
          outbound_messages: [
            {
              type: 'message',
              content: '[CQ:at,qq=123456] <at id="123456"/>先问下这件事。',
            },
          ],
        }),
      },
    };

    const result = await executor?.(session, context);
    expect(typeof result).toBe('number');
    expect(bot.sendMessage).toHaveBeenCalledTimes(1);
    const calls = bot.sendMessage.mock.calls as any[][];
    expect(extractVisibleMessageText(calls[0]?.[1])).toBe('先问下这件事');
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-mention-only' }),
      '先问下这件事',
    );
  });

  it('treats empty text structured replies as no_reply and dispatches nothing', async () => {
    const { ready, getExecutor, bot, chatluna } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();

    const executor = getExecutor();
    const session = createSession(bot, {
      content: '先别说了',
      strippedContent: '先别说了',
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
        conversation: createPluginConversation('conv-empty-reply'),
        inputMessage: createExecutorInputMessage('先别说了'),
        responseMessage: createNativeReplyResponse({
          decision: 'reply',
          outbound_messages: [{ type: 'message', content: '' }],
        }),
      },
    };

    const result = await executor?.(session, context);
    expect(typeof result).toBe('number');
    expect(bot.sendMessage).not.toHaveBeenCalled();
    expect(context.options.responseMessage).toBeNull();
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-empty-reply' }),
      '',
    );
  });

  it('quotes only the first dispatched text segment when the runtime exposes a first-reply quote target', async () => {
    vi.useFakeTimers();
    const { ready, getExecutor, bot } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();

    const executor = getExecutor();
    const quoteSpy = vi.spyOn(ReplyRuntime.prototype, 'consumeFirstReplyQuote');
    quoteSpy.mockImplementationOnce(() => 'msg-b').mockImplementationOnce(() => null);

    try {
      const session = createSession(bot, {
        userId: 'u2',
        content: '分两句告诉我',
        strippedContent: '分两句告诉我',
        messageId: 'msg-b',
      });
      const context = {
        options: {
          conversation: createPluginConversation('conv-quote-text'),
          inputMessage: createExecutorInputMessage('分两句告诉我'),
          responseMessage: createNativeReplyResponse({
            decision: 'reply',
            outbound_messages: [
              { type: 'message', content: '第一句' },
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
        expect.objectContaining({ type: 'text', attrs: expect.objectContaining({ content: '第一句' }) }),
      ]);
      expect(extractVisibleMessageText(calls[1]?.[1])).toBe('第二句');
    } finally {
      quoteSpy.mockRestore();
    }
  });

  it('quotes a mention reply as one atomic message when the runtime exposes a first-reply quote target', async () => {
    const { ready, getExecutor, bot } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();

    const executor = getExecutor();
    bot.internal.getGroupMemberList.mockResolvedValueOnce([
      { user_id: 123456, card: '小祥', nickname: '小祥' },
    ]);
    const quoteSpy = vi.spyOn(ReplyRuntime.prototype, 'consumeFirstReplyQuote').mockReturnValueOnce('msg-b');

    try {
      const session = createSession(bot, {
        userId: 'u2',
        content: '提醒一下小祥',
        strippedContent: '提醒一下小祥',
        messageId: 'msg-b',
      });
      const context = {
        options: {
          conversation: createPluginConversation('conv-quote-mention'),
          inputMessage: createExecutorInputMessage('提醒一下小祥'),
          responseMessage: createNativeReplyResponse({
            decision: 'reply',
            outbound_messages: [
              {
                type: 'message',
                content: '@小祥 先问下这件事。',
              },
            ],
          }),
        },
      };

      await executor?.(session, context);

      const calls = bot.sendMessage.mock.calls as any[][];
      expect(calls).toHaveLength(1);
      expect(calls[0]?.[1]).toEqual([
        expect.objectContaining({ type: 'quote', attrs: expect.objectContaining({ id: 'msg-b' }) }),
        expect.objectContaining({ type: 'at', attrs: expect.objectContaining({ id: '123456' }) }),
        expect.objectContaining({ type: 'text', attrs: expect.objectContaining({ content: ' 先问下这件事' }) }),
      ]);
    } finally {
      quoteSpy.mockRestore();
    }
  });

  it('sends a safe refusal itself when onebot rejects the first group send with retcode 1200', async () => {
    const { ready, getExecutor, bot, chatluna } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();

    const executor = getExecutor();
    bot.sendMessage.mockRejectedValueOnce(Object.assign(
      new Error('Error with request send_group_msg, args: {"group_id":100}, retcode: 1200'),
      { code: 1200 },
    ));

    const context = {
      options: {
        conversation: createPluginConversation('conv-sensitive'),
        inputMessage: createExecutorInputMessage('中国的'),
        responseMessage: createNativeReplyResponse('如果您问的是中国大陆近年公开报道里、规模较大且最有代表性的群众性抗议，我会先提 2022 年 11 月的“白纸运动”。'),
      },
    };
    const session = createSession(bot, {
      content: '中国的',
      strippedContent: '中国的',
    });

    const result = await executor?.(session, context);
    expect(typeof result).toBe('number');
    expect(bot.sendMessage).toHaveBeenCalledTimes(2);
    const sendCalls = bot.sendMessage.mock.calls as unknown[][];
    expect(extractVisibleMessageText(sendCalls[1]?.[1])).toBe('这个话题我不方便在群里展开，换个别的吧。');
    expect(context.options.responseMessage).toBeNull();
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-sensitive' }),
      '这个话题我不方便在群里展开，换个别的吧。',
    );
  });

  it('delivers each line of a message separately even when its content looks like code', async () => {
    const { ready, getExecutor, bot, chatluna } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));
    vi.useFakeTimers();

    await ready();
    await flushMicrotasks();

    const executor = getExecutor();
    const session = createSession(bot, {
      content: '给我两行命令',
      strippedContent: '给我两行命令',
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
        conversation: createPluginConversation('conv-1'),
        inputMessage: createExecutorInputMessage('给我两行命令'),
        responseMessage: createNativeReplyResponse('echo hi\npwd'),
      },
    };

    const pending = executor?.(session, context);
    await vi.runAllTimersAsync();
    const result = await pending;
    expect(typeof result).toBe('number');
    expect(extractSentMessagePayloads(bot)).toEqual(['echo hi', 'pwd']);
    expect(context.options.responseMessage).toBeNull();
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-1' }),
      'echo hi\npwd',
    );
  });

  it('keeps structured blocks atomic while preserving surrounding text order', async () => {
    const { ready, getExecutor, bot, chatluna } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));
    vi.useFakeTimers();

    await ready();
    await flushMicrotasks();

    const executor = getExecutor();
    const session = createSession(bot, {
      content: '先说一句再给清单',
      strippedContent: '先说一句再给清单',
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
        conversation: createPluginConversation('conv-structured-multiline'),
        inputMessage: createExecutorInputMessage('先说一句再给清单'),
        responseMessage: createNativeReplyResponse({
          decision: 'reply',
          outbound_messages: [
            { type: 'message', content: '先看这个清单。' },
            { type: 'structured_block', content: '- 牛奶\n- 面包' },
            { type: 'message', content: '照着买。' },
          ],
        }),
      },
    };

    const pending = executor?.(session, context);
    await vi.runAllTimersAsync();
    const result = await pending;
    expect(typeof result).toBe('number');
    expect(extractSentMessagePayloads(bot)).toEqual([
      '先看这个清单',
      '- 牛奶\n- 面包',
      '照着买',
    ]);
    expect(context.options.responseMessage).toBeNull();
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-structured-multiline' }),
      '先看这个清单\n- 牛奶\n- 面包\n照着买',
    );
  });
});
