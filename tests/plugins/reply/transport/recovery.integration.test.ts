import './fixtures/setup.js';
import { describe, expect, it, vi } from 'vitest';
import {
  ReplyDeliveryCheckpointStore
} from '../../../../src/plugins/reply/delivery/checkpoint-store.js';
import { recoverReplyDeliveryCheckpoints } from '../../../../src/plugins/reply/delivery/recovery.js';
import { createHarness, createPersistentCheckpointDatabaseOverrides } from './fixtures/harness.js';
import { createExecutorInputMessage, createPluginConversation, createRawReplyResponse, createNativeReplyResponse, createSession, extractSentMessagePayloads } from './fixtures/messages.js';

describe('reply transport / recovery', () => {
  it('sends model-authored speech through the active delivery checkpoint', async () => {
    const { ready, getPrepare, speak, bot } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));
    await ready();

    const session = createSession(bot, {
      content: '帮我搜一下今天的天气',
      strippedContent: '帮我搜一下今天的天气',
    });
    const context = {
      options: {
        conversation: createPluginConversation('conv-progress'),
        inputMessage: { content: '帮我搜一下今天的天气', additional_kwargs: {} },
      },
    };
    await getPrepare()?.(session, context);

    await speak(session);

    expect(session.send).not.toHaveBeenCalled();
    expect(extractSentMessagePayloads(bot)).toEqual([
      '这件事听起来确实让人难受。',
    ]);
  });

  it('does not retry speech after an ambiguous delivery receipt', async () => {
    const { ready, getPrepare, speak, bot } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));
    await ready();

    const session = createSession(bot, {
      content: '帮我查一下，再翻翻之前的记录',
      strippedContent: '帮我查一下，再翻翻之前的记录',
    });
    vi.mocked(bot.sendMessage)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(['progress-message-id']);
    const context = {
      options: {
        conversation: createPluginConversation('conv-progress-receipt'),
        inputMessage: { content: '帮我查一下，再翻翻之前的记录', additional_kwargs: {} },
      },
    };
    await getPrepare()?.(session, context);

    await expect(speak(session)).rejects.toThrow();

    expect(bot.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('closes visible progress when the final structured output is invalid', async () => {
    const {
      ready,
      getPrepare,
      getExecutor,
      speak,
      bot,
      chatluna,
    } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));
    await ready();

    const session = createSession(bot, {
      content: '帮我搜一下今天的天气',
      strippedContent: '帮我搜一下今天的天气',
      messageId: 'msg-progress-invalid',
    });
    const context = {
      options: {
        conversation: createPluginConversation('conv-progress-invalid'),
        inputMessage: createExecutorInputMessage('帮我搜一下今天的天气'),
        responseMessage: createRawReplyResponse('没有遵守结构协议'),
      },
    };
    await getPrepare()?.(session, context);
    await speak(session);

    await getExecutor()?.(session, context);

    expect(session.send).not.toHaveBeenCalled();
    expect(extractSentMessagePayloads(bot)).toEqual([
      '这件事听起来确实让人难受。',
      '刚才没整理好，麻烦你再问我一次。',
    ]);
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-progress-invalid' }),
      '这件事听起来确实让人难受。\n刚才没整理好，麻烦你再问我一次。',
    );
  });

  it('recovers a confirmed failure closure when history normalization stops before checkpoint cleanup', async () => {
    const persistence = createPersistentCheckpointDatabaseOverrides();
    const {
      ready,
      getPrepare,
      getExecutor,
      speak,
      bot,
      database,
    } = createHarness({
      ...persistence,
      reconcileDeliveredHistoryImpl: async () => {
        throw new Error('history commit interrupted');
      },
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));
    await ready();

    const session = createSession(bot, {
      content: '帮我查一下',
      strippedContent: '帮我查一下',
      messageId: 'msg-progress-crash',
    });
    const context = {
      options: {
        conversation: createPluginConversation('conv-progress-crash'),
        inputMessage: createExecutorInputMessage('帮我查一下'),
        responseMessage: createRawReplyResponse('没有遵守结构协议'),
      },
    };
    await getPrepare()?.(session, context);
    await speak(session);

    await expect(getExecutor()?.(session, context)).rejects.toThrow('history commit interrupted');
    expect(persistence.rows.size).toBe(1);
    const [checkpoint] = [...persistence.rows.values()];
    const confirmed = JSON.parse(checkpoint.confirmedUnitsJson) as Array<Record<string, unknown>>;
    expect(confirmed).toEqual([
      expect.objectContaining({ persistToHistory: true }),
      expect.objectContaining({
        historyText: '刚才没整理好，麻烦你再问我一次。',
        persistToHistory: true,
        receipt: ['msg-id'],
      }),
    ]);

    const reconcileHistory = vi.fn(async () => ({ requestBoundaryFound: true }));
    await recoverReplyDeliveryCheckpoints({
      store: new ReplyDeliveryCheckpointStore(database as never, () => Date.now()),
      reconcileHistory,
    });
    expect(reconcileHistory).toHaveBeenCalledWith(expect.objectContaining({
      confirmedVisibleText: '这件事听起来确实让人难受。\n刚才没整理好，麻烦你再问我一次。',
    }));
    expect(persistence.rows.size).toBe(0);
  });

  it('blocks a later conversation turn until the prior unreconciled checkpoint is recovered', async () => {
    const persistence = createPersistentCheckpointDatabaseOverrides();
    let normalizationFails = true;
    const harness = createHarness({
      ...persistence,
      reconcileDeliveredHistoryImpl: async (_room, finalVisibleText) => {
        if (normalizationFails) throw new Error('history database unavailable');
        return {
          requestBoundaryFound: true,
          normalizedText: finalVisibleText,
        };
      },
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));
    await harness.ready();

    const createTurn = (content: string) => {
      const session = createSession(harness.bot, { content, strippedContent: content });
      return {
        session,
        context: {
          options: {
            conversation: createPluginConversation('conv-reconciliation-gate'),
            inputMessage: createExecutorInputMessage(content),
            responseMessage: createNativeReplyResponse(`回复：${content}`),
          },
        },
      };
    };

    const first = createTurn('第一条');
    await harness.getPrepare()?.(first.session, first.context);
    await expect(harness.getExecutor()?.(first.session, first.context)).rejects.toThrow(
      'history database unavailable',
    );
    expect(harness.bot.sendMessage).toHaveBeenCalledTimes(1);
    expect(persistence.rows.size).toBe(1);
    const failedRequestId = [...persistence.rows.keys()][0];

    const blocked = createTurn('第二条');
    await expect(harness.getPrepare()?.(blocked.session, blocked.context)).rejects.toThrow(
      'history database unavailable',
    );
    expect(harness.bot.sendMessage).toHaveBeenCalledTimes(1);
    expect([...persistence.rows.keys()]).toEqual([failedRequestId]);

    normalizationFails = false;
    const recovered = createTurn('第三条');
    await harness.getPrepare()?.(recovered.session, recovered.context);
    expect([...persistence.rows.keys()]).not.toContain(failedRequestId);
    await harness.getExecutor()?.(recovered.session, recovered.context);
    expect(harness.bot.sendMessage).toHaveBeenCalledTimes(2);
    expect(persistence.rows.size).toBe(0);
  });

  it('ends silently after a complete conversational utterance', async () => {
    const {
      ready,
      getPrepare,
      getExecutor,
      speak,
      bot,
      chatluna,
    } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));
    await ready();

    const session = createSession(bot, {
      content: '帮我找找之前有没有提过这件事',
      strippedContent: '帮我找找之前有没有提过这件事',
    });
    const context = {
      options: {
        conversation: createPluginConversation('conv-progress-no-reply'),
        inputMessage: createExecutorInputMessage('帮我找找之前有没有提过这件事'),
        responseMessage: createNativeReplyResponse({
          decision: 'no_reply',
          outbound_messages: null,
        }),
      },
    };
    await getPrepare()?.(session, context);
    await speak(session);

    await getExecutor()?.(session, context);

    expect(session.send).not.toHaveBeenCalled();
    expect(extractSentMessagePayloads(bot)).toEqual([
      '这件事听起来确实让人难受。',
    ]);
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-progress-no-reply' }),
      '这件事听起来确实让人难受。',
    );
  });

  it('reconciles an empty no-reply tail immediately when no progress was sent', async () => {
    const persistence = createPersistentCheckpointDatabaseOverrides();
    const { ready, getPrepare, getExecutor, bot, chatluna } = createHarness(persistence);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));
    await ready();

    const session = createSession(bot, {
      content: '先不用回复',
      strippedContent: '先不用回复',
    });
    const context = {
      options: {
        conversation: createPluginConversation('conv-no-progress-no-reply'),
        inputMessage: createExecutorInputMessage('先不用回复'),
        responseMessage: createNativeReplyResponse({
          decision: 'no_reply',
          outbound_messages: null,
        }),
      },
    };
    await getPrepare()?.(session, context);
    await getExecutor()?.(session, context);

    expect(session.send).not.toHaveBeenCalled();
    expect(bot.sendMessage).not.toHaveBeenCalled();
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-no-progress-no-reply' }),
      '',
    );
    expect(persistence.rows.size).toBe(0);
  });

  it('authorizes a trusted image tool artifact only for the active reply run', async () => {
    const {
      ready,
      getPrepare,
      getExecutor,
      getProgressCallbacksProvider,
      bot,
    } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));
    await ready();

    const assetRef = 'http://127.0.0.1:5140/chatluna-storage/temp/cf-profile-user-1234.png';
    const session = createSession(bot, {
      content: '查一下这个 CF 用户',
      strippedContent: '查一下这个 CF 用户',
    });
    const context = {
      options: {
        conversation: createPluginConversation('conv-trusted-artifact'),
        inputMessage: createExecutorInputMessage('查一下这个 CF 用户'),
        responseMessage: createNativeReplyResponse({
          decision: 'reply',
          outbound_messages: [{ type: 'image', assetRef, alt: '培养方案卡片' }],
        }),
      },
    };
    await getPrepare()?.(session, context);
    const callbacks = await getProgressCallbacksProvider()?.({
      session,
      conversation: { id: 'conv-trusted-artifact' },
      requestId: 'chatluna-request-artifact',
    }) as { handleCustomEvent?: (...args: unknown[]) => Promise<void> } | undefined;

    await callbacks?.handleCustomEvent?.('chatluna-agent-event', {
      context: { kind: 'main', requestId: 'chatluna-request-artifact' },
      event: {
        type: 'tool-result',
        steps: [{
          action: { tool: 'hbu_jw_course_guidance_context' },
          observation: JSON.stringify({
            tool: 'hbu_jw_course_guidance_context',
            card: { assetRef, alt: '培养方案卡片', expiresInHours: 1 },
            recommendedReplyOrder: ['card-image', 'validated-course-recommendations'],
          }),
        }],
      },
    }, 'callback-run');

    await getExecutor()?.(session, context);

    expect(bot.sendMessage).toHaveBeenCalledTimes(1);
    expect((bot.sendMessage.mock.calls as any[][])[0]?.[1]).toEqual(
      expect.objectContaining({
        type: 'img',
        attrs: expect.objectContaining({ src: assetRef }),
      }),
    );
  });

  it('cleans the active reply run when prompt compilation fails', async () => {
    const {
      ready,
      getPrepare,
      getPolicy,
      getPromptCompiler,
      getProgressCallbacksProvider,
      bot,
      inject,
    } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));
    await ready();

    const session = createSession(bot, {
      content: '帮我搜一下今天的天气',
      strippedContent: '帮我搜一下今天的天气',
    });
    const context = {
      options: {
        conversation: createPluginConversation('conv-prompt-error'),
        inputMessage: { content: '帮我搜一下今天的天气', additional_kwargs: {} },
      },
    };
    await getPrepare()?.(session, context);
    await getPolicy()?.(session, context);
    const callbacks = await getProgressCallbacksProvider()?.({
      session,
      conversation: { id: 'conv-prompt-error' },
      requestId: 'chatluna-request-error',
    }) as { handleCustomEvent?: (...args: unknown[]) => Promise<void> } | undefined;

    inject.mockImplementationOnce(() => {
      throw new Error('prompt injection failed');
    });
    await expect(getPromptCompiler()?.(session, context)).rejects.toThrow('prompt injection failed');

    await callbacks?.handleCustomEvent?.('chatluna-agent-event', {
      context: { kind: 'main', requestId: 'chatluna-request-error' },
      event: { type: 'tool-call', actions: [{ tool: 'web_search' }] },
    }, 'callback-run');
    expect(session.send).not.toHaveBeenCalled();
    expect(session.state.qqReplyTransport?.runId).toBeUndefined();
  });
});
