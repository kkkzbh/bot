import './fixtures/setup.js';
import { describe, expect, it, vi } from 'vitest';
import { promptAssemblyMocks } from './fixtures/setup.js';
import { createHarness } from './fixtures/harness.js';
import { createPluginConversation, createRawChatReplyV1Response, createSession, createStickerState, extractVisibleMessageText, flushMicrotasks } from './fixtures/messages.js';

describe('reply transport / prompt', () => {
  it('compiles QQ reply turns into explicit agent prompt envelopes and requests structured output', async () => {
    const { ready, getPrepare, getPolicy, getPromptCompiler, bot, inject } = createHarness();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === 'http://127.0.0.1:8082/healthz') {
          throw new Error('connect timeout');
        }
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );

    await ready();
    await flushMicrotasks();

    const prepare = getPrepare();
    const policy = getPolicy();
    const promptCompiler = getPromptCompiler();
    const session = createSession(bot, {
      content: '请发一条语音给我听',
      strippedContent: '请发一条语音给我听',
    });
    const context = {
      options: {
        conversation: {
          conversationId: 'conv-1',
          conversation: {
            id: 'conv-1',
            model: 'qqbot-primary/main-chat',
            preset: 'sakiko',
            chatMode: 'plugin',
          },
        },
        inputMessage: {
          content: '请发一条语音给我听',
          additional_kwargs: {},
        },
      },
    };

    await prepare?.(session, context);
    const preparedOptions = context.options as typeof context.options & { messageId?: string };
    expect(promptAssemblyMocks.beginPromptAssemblyTurn).toHaveBeenCalledWith(
      'conv-1',
      { turnId: preparedOptions.messageId },
    );
    await policy?.(session, context);
    await promptCompiler?.(session, context);
    expect((context.options.conversation.conversation as any).chatMode).toBe('plugin');
    expect(promptAssemblyMocks.registerPromptFragment).not.toHaveBeenCalledWith(
      'conv-1',
      expect.objectContaining({ source: 'qqbot_reply_transport_capability' }),
    );
    expect(promptAssemblyMocks.registerPromptFragment).not.toHaveBeenCalledWith(
      'conv-1',
      expect.objectContaining({ source: 'qqbot_reply_transport_execution_rules' }),
    );
    expect(promptAssemblyMocks.registerPromptFragment).not.toHaveBeenCalledWith(
      'conv-1',
      expect.objectContaining({ source: 'qqbot_reply_delivery_safety' }),
    );
    expect(promptAssemblyMocks.clearPromptAssemblyTurn).toHaveBeenCalledWith('conv-1');
    expect(inject).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'qqbot_reply_prompt_envelope_system',
        conversationId: 'conv-1',
        stage: 'injections',
        value: expect.arrayContaining([
          expect.objectContaining({
            role: 'system',
            content: expect.stringContaining('Context Interpretation Protocol'),
            additional_kwargs: expect.objectContaining({
              qqbot_context: expect.objectContaining({
                source: 'qqbot_context_interpretation_protocol',
              }),
            }),
          }),
          expect.objectContaining({
            role: 'system',
            content: expect.stringContaining('Structured Reply Contract'),
            additional_kwargs: expect.objectContaining({
              qqbot_context: expect.objectContaining({
                source: 'qqbot_structured_reply_contract',
              }),
            }),
          }),
        ]),
      }),
    );
    expect(context.options.inputMessage.additional_kwargs).toEqual(
      expect.objectContaining({
        qqbot_reply_mode: 'agent',
        qqbot_final_response_contract: expect.objectContaining({
          protocol: 'chat_reply_v1',
          schema: null,
          instruction: expect.stringContaining('qqbot_submit_reply'),
          terminalTool: 'qqbot_submit_reply',
        }),
      }),
    );
  });

  it('keeps terminal reply submission rules in the agent system envelope and final response contract', async () => {
    vi.stubEnv('QQ_VOICE_OUTPUT_LANGUAGE', 'ja');
    const { ready, getPrepare, getPolicy, getPromptCompiler, bot, inject } = createHarness({
      pluginConfig: { voiceOutputLanguage: 'ja' },
      modelOptions: { mainProtocol: 'chat_reply_v1' },
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();

    const prepare = getPrepare();
    const policy = getPolicy();
    const promptCompiler = getPromptCompiler();
    const session = createSession(bot, {
      content: '用语音说说我的性格',
      strippedContent: '用语音说说我的性格',
    });
    const context = {
      options: {
        conversation: createPluginConversation('conv-chat-reply-v1'),
        inputMessage: {
          content: '用语音说说我的性格',
          additional_kwargs: {},
        },
      },
    };

    await prepare?.(session, context);
    await policy?.(session, context);
    await promptCompiler?.(session, context);

    const injectedEnvelope = inject.mock.calls.find((call) => {
      const payload = call[0] as Record<string, any> | undefined;
      return payload?.name === 'qqbot_reply_prompt_envelope_system';
    })?.[0];
    const envelopeText = (injectedEnvelope?.value ?? [])
      .map((message: { content?: unknown }) => String(message?.content ?? ''))
      .join('\n\n');

    expect(inject).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'qqbot_reply_prompt_envelope_system',
        conversationId: 'conv-chat-reply-v1',
        value: expect.arrayContaining([
          expect.objectContaining({
            role: 'system',
            content: expect.stringContaining('qqbot_submit_reply'),
          }),
        ]),
      }),
    );
    expect(envelopeText).toContain('当前语音输出目标语言：日语');
    expect(context.options.inputMessage.additional_kwargs).toEqual(
      expect.objectContaining({
        qqbot_reply_mode: 'agent',
        qqbot_final_response_contract: expect.objectContaining({
          protocol: 'chat_reply_v1',
          schema: null,
          instruction: expect.stringContaining('qqbot_submit_reply'),
          terminalTool: 'qqbot_submit_reply',
        }),
        overrideRequestParams: expect.objectContaining({
        }),
      }),
    );
    const chatReplyAdditionalKwargs = context.options.inputMessage.additional_kwargs as Record<string, any>;
    expect(chatReplyAdditionalKwargs.qqbot_final_response_instruction).toContain('qqbot_submit_reply');
    const finalContract = chatReplyAdditionalKwargs.qqbot_final_response_contract;
    expect(finalContract.instruction).toContain('当前语音输出目标语言：日语');
  });

  it('keeps the authorized sticker catalog for the whole reply run', async () => {
    const { ready, getPrepare, getPolicy, getPromptCompiler, getExecutor, bot } = createHarness({
      modelOptions: { mainProtocol: 'chat_reply_v1' },
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();

    const session = createSession(bot, {
      content: '发一个开心点的表情包庆祝一下。',
      strippedContent: '发一个开心点的表情包庆祝一下。',
      state: { qqSticker: createStickerState() },
    });
    const context: Record<string, any> = {
      options: {
        conversation: createPluginConversation('conv-sticker-run-snapshot'),
        inputMessage: {
          content: '发一个开心点的表情包庆祝一下。',
          additional_kwargs: {},
        },
      },
    };

    await getPrepare()?.(session, context);
    await getPolicy()?.(session, context);
    await getPromptCompiler()?.(session, context);

    delete session.state.qqSticker;
    context.options.responseMessage = createRawChatReplyV1Response([
      'CHAT_REPLY_V1 abc12345',
      'DECISION reply',
      'BEGIN meme',
      '|无语地看对方一眼',
      'END',
      'DONE abc12345',
    ]);

    await expect(getExecutor()?.(session, context)).resolves.toEqual(expect.any(Number));
    expect(bot.sendMessage).toHaveBeenCalledTimes(1);
    const sends = bot.sendMessage.mock.calls as any[][];
    expect(extractVisibleMessageText(sends[0]?.[1])).toContain('<img src="data:image/png;base64,');
  });

  it('removes mention modality from the injected schema for private chats', async () => {
    const { ready, getPrepare, getPolicy, getPromptCompiler, bot } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();

    const prepare = getPrepare();
    const policy = getPolicy();
    const promptCompiler = getPromptCompiler();
    const session = createSession(bot, {
      isDirect: true,
      channelId: 'private:u1',
      guildId: undefined,
      content: '请@我一下',
      strippedContent: '请@我一下',
    });
    const context = {
      options: {
        conversation: createPluginConversation('conv-private'),
        inputMessage: {
          content: '请@我一下',
          additional_kwargs: {},
        },
      },
    };

    await prepare?.(session, context);
    await policy?.(session, context);
    await promptCompiler?.(session, context);

    expect(promptAssemblyMocks.registerPromptFragment).not.toHaveBeenCalledWith(
      'conv-private',
      expect.objectContaining({ source: 'qqbot_reply_delivery_safety' }),
    );
    const contract = (context.options.inputMessage.additional_kwargs as Record<string, any>).qqbot_final_response_contract as Record<string, any> | undefined;
    const schema = contract?.schema as Record<string, any> | undefined;
    const messageSchema = (schema?.properties?.result?.anyOf ?? [])
      .flatMap((variant: any) => variant?.properties?.messages?.items?.anyOf ?? [])
      .find((item: any) => item.title === 'MessageItem');
    expect(messageSchema?.properties?.mentions).toBeUndefined();
  });

  it('injects explicit group speaker identity rules and current speaker identity into the reply prompt envelope', async () => {
    const { ready, getPrepare, getPolicy, getPromptCompiler, bot, inject } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();

    const prepare = getPrepare();
    const policy = getPolicy();
    const promptCompiler = getPromptCompiler();
    const session = createSession(bot, {
      content: '交个朋友怎么样？',
      strippedContent: '交个朋友怎么样？',
      userId: 'u2',
      author: {
        nick: '小祥',
        name: '小祥QQ昵称',
      },
    });
    const context = {
      options: {
        conversation: createPluginConversation('conv-group'),
        inputMessage: {
          content: '交个朋友怎么样？',
          additional_kwargs: {},
        },
      },
    };

    await prepare?.(session, context);
    await policy?.(session, context);
    await promptCompiler?.(session, context);

    const injectedEnvelope = inject.mock.calls.find((call) => {
      const payload = call[0] as Record<string, any> | undefined;
      return payload?.name === 'qqbot_reply_prompt_envelope_system';
    })?.[0];
    expect(injectedEnvelope).toBeDefined();

    const envelopeText = (injectedEnvelope?.value ?? []).map((message: { content?: unknown }) => String(message?.content ?? '')).join('\n');
    expect(envelopeText).toContain('speaker_id=<id>');
    expect(envelopeText).toContain('不同 speaker_id 的消息当成同一个人');
    expect(envelopeText).toContain('最新一条真实用户消息对应本轮直接回应对象');
    expect(envelopeText).toContain('直接在 `message.content` 里写 `@群名片 `');
    expect(envelopeText).not.toContain('当前回合允许使用一条简短 `voice`');
    expect(envelopeText).not.toContain('"displayName": "小祥"');
    expect(envelopeText).not.toContain('"userId": "u2"');
    expect(context.options.inputMessage.additional_kwargs).toEqual(
      expect.objectContaining({
        qqbot_speaker_format: {
          version: 'speaker_id_v1',
          speakerId: 'u2',
          speakerName: '小祥',
          isDirect: false,
        },
      }),
    );
  });

  it('rejects non-plugin rooms during prepare before the model runs', async () => {
    const { ready, getPrepare, getPolicy, getPromptCompiler, bot, inject } = createHarness();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === 'http://127.0.0.1:8082/healthz') {
          throw new Error('connect timeout');
        }
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );

    await ready();
    await flushMicrotasks();

    const prepare = getPrepare();
    const policy = getPolicy();
    const promptCompiler = getPromptCompiler();
    const session = createSession(bot, {
      content: '查一下苹果说的液态玻璃是什么',
      strippedContent: '查一下苹果说的液态玻璃是什么',
    });
    const context = {
      options: {
        conversation: createPluginConversation('conv-chat', {
          model: 'qqbot-primary/main-chat',
          preset: 'sakiko',
          chatMode: 'chat',
        }),
        inputMessage: {
          content: '查一下苹果说的液态玻璃是什么',
          additional_kwargs: {},
        },
      },
    };

    await expect(prepare?.(session, context)).rejects.toThrow('room.chatMode=plugin');
    expect(policy).toBeDefined();
    expect(promptCompiler).toBeDefined();
    expect(inject).not.toHaveBeenCalled();
  });

  it('stops the prepare stage early when the turn input is empty', async () => {
    const { ready, getPrepare, bot } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();

    const prepare = getPrepare();
    const session = createSession(bot, {
      content: '   ',
      strippedContent: '   ',
    });
    const result = await prepare?.(session, {
      options: {
        conversation: createPluginConversation('conv-empty'),
      },
    });

    expect(result).toBe(1);
  });

  it('rejects plugin rooms when the runtime model does not support structured json schema', async () => {
    const { ready, getPrepare, bot, chatluna } = createHarness({
      mutateModelSnapshot(snapshot) {
        const mainModel = snapshot.models.find((model) => model.id === 'main-chat');
        if (!mainModel) throw new Error('test main model is missing.');
        mainModel.capabilities.structuredOutput = false;
        mainModel.structuredOutputProtocol = null;
      },
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();

    const prepare = getPrepare();
    const session = createSession(bot, {
      content: '查一下液态玻璃是什么',
      strippedContent: '查一下液态玻璃是什么',
    });
    const context = {
      options: {
        conversation: createPluginConversation('conv-research'),
        inputMessage: {
          content: '查一下液态玻璃是什么',
          additional_kwargs: {},
        },
      },
    };

    await expect(prepare?.(session, context)).rejects.toThrow(
      'main.chat requires structuredOutput capability',
    );
    expect(chatluna.createChatModel).not.toHaveBeenCalled();
  });
});
