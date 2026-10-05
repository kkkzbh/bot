import './fixtures/setup.js';
import { describe, expect, it, vi } from 'vitest';
import { loggerMocks } from './fixtures/setup.js';
import { createHarness } from './fixtures/harness.js';
import { createExecutorInputMessage, createPluginConversation, createPluginConversationFromRoom, createPluginRoom, createNativeReplyResponse, createSession, extractSentMessagePayloads, flushMicrotasks, withExecutorInputContract } from './fixtures/messages.js';

describe('reply transport / queue', () => {
  it('serializes turns instead of interrupting when reply interrupt is disabled', async () => {
    const { ready, getPrepare, getExecutor, bot } = createHarness({ replyInterruptEnabled: false });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();

    const prepare = getPrepare();
    const executor = getExecutor();
    const session1 = createSession(bot, {
      content: '第一条',
      strippedContent: '第一条',
    });
    const session2 = createSession(bot, {
      content: '第二条',
      strippedContent: '第二条',
    });
    const prepareContext1 = { options: { conversation: createPluginConversation('conv-serial') } };
    const prepareContext2 = { options: { conversation: createPluginConversation('conv-serial') } };

    await prepare?.(session1, prepareContext1);

    let secondPrepared = false;
    const prepareSecondPromise = prepare?.(session2, prepareContext2).then(() => {
      secondPrepared = true;
    });

    await flushMicrotasks();
    expect(secondPrepared).toBe(false);

    await executor?.(session1, {
      options: {
        conversation: createPluginConversation('conv-serial'),
        inputMessage: createExecutorInputMessage('第一条'),
        responseMessage: createNativeReplyResponse('第一条回复'),
      },
    });

    await prepareSecondPromise;
    expect(secondPrepared).toBe(true);
    expect(extractSentMessagePayloads(bot)).toEqual(['第一条回复']);
  });

  it('requeues self-interruptions to the group tail while keeping one shared group queue', async () => {
    vi.useFakeTimers();
    const { ready, getPrepare, getExecutor, bot } = createHarness({ replyInterruptEnabled: true });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();

    const prepare = getPrepare();
    const executor = getExecutor();
    const room = createPluginRoom('conv-group-tail');
    const sessionA1 = createSession(bot, {
      userId: 'u1',
      content: 'A1',
      strippedContent: 'A1',
      author: { nick: '甲', name: '甲' },
    });
    const sessionB = createSession(bot, {
      userId: 'u2',
      content: 'B1',
      strippedContent: 'B1',
      author: { nick: '乙', name: '乙' },
    });
    const sessionA2 = createSession(bot, {
      userId: 'u1',
      content: 'A2',
      strippedContent: 'A2',
      author: { nick: '甲', name: '甲' },
    });
    const contextA1 = {
      options: {
        conversation: createPluginConversationFromRoom(room),
        inputMessage: { content: 'A1', additional_kwargs: {} },
      },
    };
    const contextB = {
      options: {
        conversation: createPluginConversationFromRoom(room),
        inputMessage: { content: 'B1', additional_kwargs: {} },
      },
    };
    const contextA2 = {
      options: {
        conversation: createPluginConversationFromRoom(room),
        inputMessage: { content: 'A2', additional_kwargs: {} },
      },
    };

    await prepare?.(sessionA1, contextA1);
    const firstRequestSignal = (contextA1.options as Record<string, unknown>).requestSignal as AbortSignal;

    let bResolved = false;
    const prepareBPromise = prepare?.(sessionB, contextB).then((result) => {
      bResolved = true;
      return result;
    });

    await vi.advanceTimersByTimeAsync(450);
    await flushMicrotasks();
    expect(bResolved).toBe(false);

    let a2Resolved = false;
    const prepareA2Promise = prepare?.(sessionA2, contextA2).then((result) => {
      a2Resolved = true;
      return result;
    });
    await flushMicrotasks();
    expect(firstRequestSignal.aborted).toBe(true);
    await sessionA1.state.qqReplyTransport.handleRequestModelError(
      firstRequestSignal.reason,
      { requestBoundaryPersisted: false },
    );

    await vi.advanceTimersByTimeAsync(450);
    await flushMicrotasks();

    expect(bResolved).toBe(true);
    await prepareBPromise;
    expect(a2Resolved).toBe(false);
    expect(contextB.options.inputMessage.content).toBe('B1');
    expect((contextB.options as Record<string, unknown>).requestSignal).toBeInstanceOf(AbortSignal);
    expect(((contextB.options as Record<string, unknown>).requestSignal as AbortSignal).aborted).toBe(false);

    await executor?.(sessionB, {
      options: {
        conversation: createPluginConversationFromRoom(room),
        inputMessage: withExecutorInputContract(contextB.options.inputMessage),
        responseMessage: createNativeReplyResponse('回复B'),
      },
    });

    await prepareA2Promise;
    expect(a2Resolved).toBe(true);
    expect(contextA2.options.inputMessage.content).toBe('A1\nA2');
  });

  it('treats ChatLuna ABORTED from an interrupted run as the expected cancellation', async () => {
    const { ready, getPrepare, bot } = createHarness({ replyInterruptEnabled: true });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));
    await ready();
    await flushMicrotasks();

    const prepare = getPrepare();
    const room = createPluginRoom('conv-interrupt-aborted');
    const createTurn = (content: string) => ({
      session: createSession(bot, { userId: 'u1', content, strippedContent: content, author: { nick: '甲', name: '甲' } }),
      context: {
        options: {
          conversation: createPluginConversationFromRoom(room),
          inputMessage: { content, additional_kwargs: {} },
        },
      },
    });
    const first = createTurn('A1');
    const second = createTurn('A2');

    await prepare?.(first.session, first.context);
    const firstRequestSignal = (first.context.options as Record<string, unknown>).requestSignal as AbortSignal;
    const secondPrepared = prepare?.(second.session, second.context);
    await flushMicrotasks();
    expect(firstRequestSignal.aborted).toBe(true);

    // ChatLuna drops the abort reason and reports its own ABORTED error.
    const chatlunaAborted = Object.assign(new Error('使用 ChatLuna 时出现错误，错误码为 5。请联系开发者以解决此问题。'), {
      name: 'ChatLunaError',
      errorCode: 5,
    });
    const notice = await first.session.state.qqReplyTransport.handleRequestModelError(
      chatlunaAborted,
      { requestBoundaryPersisted: false },
    );
    await secondPrepared;

    expect(notice).toBeUndefined();
    expect(loggerMocks.error).not.toHaveBeenCalledWith(
      expect.stringContaining('reply request_conversation failed before executor cleanup'),
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
  });

  it('releases a blocked interrupt queue when request_conversation fails and keeps the failure in koishi logs only', async () => {
    const { ready, getPrepare, bot } = createHarness({ replyInterruptEnabled: true });

    await ready();
    await flushMicrotasks();

    const prepare = getPrepare();
    const room = createPluginRoom('conv-request-error');
    const sessionA = createSession(bot, {
      userId: 'u1',
      content: 'A1',
      strippedContent: 'A1',
      author: { nick: '甲', name: '甲' },
    });
    const sessionB = createSession(bot, {
      userId: 'u2',
      content: 'B1',
      strippedContent: 'B1',
      author: { nick: '乙', name: '乙' },
    });
    const contextA = {
      options: {
        conversation: createPluginConversationFromRoom(room),
        inputMessage: { content: 'A1', additional_kwargs: {} },
      },
    };
    const contextB = {
      options: {
        conversation: createPluginConversationFromRoom(room),
        inputMessage: { content: 'B1', additional_kwargs: {} },
      },
    };

    await prepare?.(sessionA, contextA);
    expect(sessionA.state.qqReplyTransport.suppressErrorNotice).toBe(true);
    expect(typeof sessionA.state.qqReplyTransport.handleRequestModelError).toBe('function');

    let secondPrepared = false;
    const prepareBPromise = prepare?.(sessionB, contextB).then((result) => {
      secondPrepared = true;
      return result;
    });

    await flushMicrotasks();
    expect(secondPrepared).toBe(false);

    await sessionA.state.qqReplyTransport.handleRequestModelError(
      new Error('400 invalid_request_body'),
      { requestBoundaryPersisted: false },
    );

    await expect(prepareBPromise).resolves.toBeTypeOf('number');
    expect(secondPrepared).toBe(true);
    expect(contextB.options.inputMessage.content).toBe('B1');
    expect(typeof sessionB.state.qqReplyTransport.runId).toBe('string');
    expect(bot.sendMessage).not.toHaveBeenCalled();
    expect(loggerMocks.error).toHaveBeenCalledWith(
      expect.stringContaining('reply request_conversation failed before executor cleanup: runId=%s conversationId=%s error=%s'),
      expect.any(String),
      'conv-request-error',
      '400 invalid_request_body',
    );
  });

  it('reports the real Copilot quota error instead of only ChatLuna code 103', async () => {
    const { ready, getPrepare, bot } = createHarness({ replyInterruptEnabled: true });

    await ready();
    await flushMicrotasks();

    const prepare = getPrepare();
    const session = createSession(bot, {
      userId: 'u1',
      content: '继续聊',
      strippedContent: '继续聊',
    });
    const context = {
      options: {
        conversation: createPluginConversation('conv-copilot-quota', {
          model: 'qqbot-primary/main-chat',
        }),
        inputMessage: { content: '继续聊', additional_kwargs: {} },
      },
    };
    await prepare?.(session, context);

    const origin = Object.assign(new Error(
      'Error when calling responses, Status: 402 Payment Required, Response: {"error":{"message":"You have exceeded your monthly quota","code":"quota_exceeded"}}',
    ), {
      name: 'ChatLunaHttpError',
      operation: 'Error when calling responses',
      status: 402,
      statusText: 'Payment Required',
      responseBody: '{"error":{"message":"You have exceeded your monthly quota","code":"quota_exceeded"}}',
      providerCode: 'quota_exceeded',
      providerMessage: 'Model openai/auto has exceeded its monthly quota',
    });
    const chatlunaError = Object.assign(new Error(
      '使用 ChatLuna 时出现错误，错误码为 103。请联系开发者以解决此问题。',
    ), {
      name: 'ChatLunaError',
      errorCode: 103,
      originError: origin,
      retryable: false,
    });
    const userMessage = await session.state.qqReplyTransport.handleRequestModelError(
      chatlunaError,
      { requestBoundaryPersisted: false },
    );

    expect(userMessage).toBe(
      '主聊天服务请求失败：HTTP 402，error_code=quota_exceeded，当前额度已用完。请等待额度重置、补充额度，或在管理页切换服务。',
    );
    expect(userMessage).not.toContain('GitHub');
    expect(userMessage).not.toContain('Copilot');
    expect(userMessage).not.toContain('openai/auto');
    expect(userMessage).not.toContain('You have exceeded');
    expect(session.send).not.toHaveBeenCalled();
    expect(loggerMocks.error).toHaveBeenCalledWith(
      expect.stringContaining('reply request_conversation failed before executor cleanup'),
      expect.any(String),
      'conv-copilot-quota',
      expect.stringContaining('103'),
    );
    expect(loggerMocks.error).toHaveBeenCalledWith(
      expect.stringContaining('reply model upstream failure'),
      expect.any(String),
      'conv-copilot-quota',
      '103',
      'responses',
      '402',
      'quota_exceeded',
      'You have exceeded your monthly quota',
    );
  });

  it('preserves confirmed speech when the model fails before its final reply', async () => {
    const {
      ready,
      getPrepare,
      speak,
      bot,
      chatluna,
    } = createHarness({ replyInterruptEnabled: true });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));
    await ready();

    const session = createSession(bot, {
      userId: 'u1',
      content: '帮我查一下',
      strippedContent: '帮我查一下',
    });
    const room = createPluginConversation('conv-terminal-failure');
    await getPrepare()?.(session, {
      options: {
        conversation: room,
        inputMessage: { content: '帮我查一下', additional_kwargs: {} },
      },
    });
    await speak(session);


    expect(extractSentMessagePayloads(bot)).toEqual([
      '这件事听起来确实让人难受。',
    ]);

    const terminalError = Object.assign(new Error('terminal tool missing'), {
      name: 'AgentTerminalContractError',
      code: 'ITERATION_LIMIT',
    });
    const chatlunaError = Object.assign(new Error('ChatLuna error code 103'), {
      name: 'ChatLunaError',
      errorCode: 103,
      originError: terminalError,
    });
    const userMessage = await session.state.qqReplyTransport.handleRequestModelError(
      chatlunaError,
      { requestBoundaryPersisted: false },
    );

    expect(userMessage).toBe('刚才那条没整理好。你再发一次，我重新来。');
    expect(userMessage).not.toMatch(/tool|协议|错误码|103/iu);
    expect(chatluna.reconcileDeliveredHistory).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-terminal-failure' }),
      '这件事听起来确实让人难受。',
    );
  });

  it('fails request settlement when a persisted history boundary cannot be reconciled', async () => {
    const { ready, getPrepare, bot } = createHarness({
      replyInterruptEnabled: true,
      reconcileDeliveredHistoryImpl: async () => ({
        requestBoundaryFound: false,
      }),
    });
    await ready();

    const session = createSession(bot, {
      userId: 'u1',
      content: '帮我查一下',
      strippedContent: '帮我查一下',
    });
    await getPrepare()?.(session, {
      options: {
        conversation: createPluginConversation('conv-missing-request-boundary'),
        inputMessage: { content: '帮我查一下', additional_kwargs: {} },
      },
    });

    await expect(
      session.state.qqReplyTransport.handleRequestModelError(
        new Error('provider failed after request persistence'),
        { requestBoundaryPersisted: true },
      ),
    ).rejects.toThrow('reply runtime history normalization did not find request boundary');
  });

  it('preserves image_url content when prepare rewrites aggregated input text', async () => {
    vi.useFakeTimers();
    const { ready, getPrepare, bot } = createHarness({ replyInterruptEnabled: true });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    await ready();
    await flushMicrotasks();

    const prepare = getPrepare();
    const room = createPluginRoom('conv-image-preserve');
    const sessionA1 = createSession(bot, {
      userId: 'u1',
      content: '先看这张图',
      strippedContent: '先看这张图',
      author: { nick: '甲', name: '甲' },
    });
    const sessionA2 = createSession(bot, {
      userId: 'u1',
      content: '里面是什么？',
      strippedContent: '里面是什么？',
      author: { nick: '甲', name: '甲' },
    });
    const contextA1 = {
      options: {
        conversation: createPluginConversationFromRoom(room),
        inputMessage: {
          content: [
            { type: 'text', text: '先看这张图' },
            { type: 'image_url', image_url: { url: 'https://example.com/1.png' } },
          ],
          additional_kwargs: {},
        },
      },
    };
    const contextA2 = {
      options: {
        conversation: createPluginConversationFromRoom(room),
        inputMessage: { content: '里面是什么？', additional_kwargs: {} },
      },
    };

    await prepare?.(sessionA1, contextA1);
    const firstRequestSignal = (contextA1.options as Record<string, unknown>).requestSignal as AbortSignal;

    let prepareResolved = false;
    const pendingPrepare = prepare?.(sessionA2, contextA2).then((result) => {
      prepareResolved = true;
      return result;
    });
    await flushMicrotasks();
    expect(firstRequestSignal.aborted).toBe(true);
    await sessionA1.state.qqReplyTransport.handleRequestModelError(
      firstRequestSignal.reason,
      { requestBoundaryPersisted: false },
    );

    await vi.advanceTimersByTimeAsync(450);
    await flushMicrotasks();
    expect(prepareResolved).toBe(true);

    await pendingPrepare;
    expect(contextA2.options.inputMessage.content).toEqual([
      { type: 'text', text: '先看这张图\n里面是什么？' },
      { type: 'image_url', image_url: { url: 'https://example.com/1.png' } },
    ]);

    const sessionA3 = createSession(bot, {
      userId: 'u1',
      content: '还有这张呢？',
      strippedContent: '还有这张呢？',
      author: { nick: '甲', name: '甲' },
    });
    const contextA3 = {
      options: {
        conversation: createPluginConversationFromRoom(room),
        inputMessage: {
          content: [
            { type: 'text', text: '还有这张呢？' },
            { type: 'image_url', image_url: { url: 'https://example.com/2.png', detail: 'high' } },
          ],
          additional_kwargs: {},
        },
      },
    };
    const thirdPrepare = prepare?.(sessionA3, contextA3);
    await flushMicrotasks();
    const secondRequestSignal = (contextA2.options as Record<string, unknown>).requestSignal as AbortSignal;
    expect(secondRequestSignal.aborted).toBe(true);
    await sessionA2.state.qqReplyTransport.handleRequestModelError(
      secondRequestSignal.reason,
      { requestBoundaryPersisted: false },
    );
    await vi.advanceTimersByTimeAsync(450);
    await thirdPrepare;

    expect(contextA3.options.inputMessage.content).toEqual([
      { type: 'text', text: '先看这张图\n里面是什么？\n还有这张呢？' },
      { type: 'image_url', image_url: { url: 'https://example.com/1.png' } },
      { type: 'image_url', image_url: { url: 'https://example.com/2.png', detail: 'high' } },
    ]);
  });
});
