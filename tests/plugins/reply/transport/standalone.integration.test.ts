import './fixtures/setup.js';
import { describe, expect, it, vi } from 'vitest';
import { deliverStandaloneReplyPlan } from '../../../../src/plugins/reply/index.js';
import { createHarness } from './fixtures/harness.js';
import { createSession, createStickerState } from './fixtures/messages.js';

describe('reply transport / standalone', () => {
  it('rejects standalone reply delivery outside onebot instead of falling back to ChatLuna send', async () => {
    const { bot } = createHarness();
    const session = createSession(bot, { platform: 'discord' });

    await expect(
      deliverStandaloneReplyPlan({
        runtime: {} as never,
        session: session as never,
        plan: {
          segments: [
            {
              kind: 'message',
              parts: [{ kind: 'text', content: '不应该交给 ChatLuna fallback 发送' }],
            },
          ],
        },
        modalityPolicy: null,
      }),
    ).rejects.toThrow('reply plan delivery requires a QQ or sandbox session with channelId.');
    expect(bot.sendMessage).not.toHaveBeenCalled();
  });

  it.each([
    ['missing', undefined],
    ['empty', []],
  ])('marks standalone delivery outcome unknown when the first transport receipt is %s', async (_label, receipt) => {
    const { bot } = createHarness();
    bot.sendMessage.mockImplementationOnce(async () => receipt as never);
    const session = createSession(bot);

    const delivery = await deliverStandaloneReplyPlan({
      runtime: {} as never,
      session: session as never,
      plan: {
        segments: [
          {
            kind: 'message',
            parts: [{ kind: 'text', content: '这条消息必须有发送回执。' }],
          },
        ],
      },
      modalityPolicy: null,
    });

    expect(delivery).toEqual({
      status: 'outcome_unknown',
      historyText: '',
      receipts: [],
      deliveredModalities: [],
    });
    expect(bot.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('marks standalone media delivery outcome unknown when its first receipt is malformed', async () => {
    const { bot } = createHarness();
    bot.sendMessage.mockResolvedValueOnce(['sticker-message-id', '  ']);
    const session = createSession(bot, {
      state: { qqSticker: createStickerState() },
    });

    const delivery = await deliverStandaloneReplyPlan({
      runtime: {} as never,
      session: session as never,
      plan: {
        segments: [{ kind: 'sticker', content: '无语地看对方一眼' }],
      },
      modalityPolicy: {
        canVoice: false,
        canSticker: true,
        voiceReason: 'model_choice',
        stickerReason: 'explicit_request',
      },
    });

    expect(delivery).toEqual({
      status: 'outcome_unknown',
      historyText: '',
      receipts: [],
      deliveredModalities: [],
    });
    expect(bot.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('fails a partially receipted standalone plan and commits only receipted units', async () => {
    vi.useFakeTimers();
    const { bot } = createHarness();
    bot.sendMessage
      .mockResolvedValueOnce(['text-message-id'])
      .mockResolvedValueOnce([]);
    const session = createSession(bot, {
      state: { qqSticker: createStickerState() },
    });

    const pending = deliverStandaloneReplyPlan({
      runtime: {} as never,
      session: session as never,
      plan: {
        segments: [
          {
            kind: 'message',
            parts: [{ kind: 'text', content: '先发出一条文字。' }],
          },
          { kind: 'sticker', content: '无语地看对方一眼' },
        ],
      },
      modalityPolicy: {
        canVoice: false,
        canSticker: true,
        voiceReason: 'model_choice',
        stickerReason: 'explicit_request',
      },
    });

    await vi.runAllTimersAsync();
    const delivery = await pending;

    expect(delivery).toEqual({
      status: 'outcome_unknown',
      historyText: '先发出一条文字。',
      receipts: [['text-message-id']],
      deliveredModalities: [],
    });
    expect(bot.sendMessage).toHaveBeenCalledTimes(2);
  });

  it('keeps content-blocked replacement semantically failed when an explicit sticker was not delivered', async () => {
    const { bot } = createHarness();
    bot.sendMessage
      .mockRejectedValueOnce(Object.assign(
        new Error('Error with request send_group_msg, retcode: 1200'),
        { code: 1200 },
      ))
      .mockResolvedValueOnce(['replacement-message-id']);
    const session = createSession(bot, {
      state: { qqSticker: createStickerState() },
    });

    const delivery = await deliverStandaloneReplyPlan({
      runtime: {} as never,
      session: session as never,
      plan: {
        segments: [{ kind: 'sticker', content: '无语地看对方一眼' }],
      },
      modalityPolicy: {
        canVoice: false,
        canSticker: true,
        voiceReason: 'model_choice',
        stickerReason: 'explicit_request',
      },
    });

    expect(delivery).toEqual(expect.objectContaining({
      status: 'failed_semantic',
      historyText: '这个话题我不方便在群里展开，换个别的吧。',
      receipts: [['replacement-message-id']],
      deliveredModalities: [],
      semanticFailure: expect.objectContaining({
        code: 'explicit_modality_delivery_missing',
        stage: 'delivery',
        missingModalities: ['sticker'],
      }),
    }));
    expect(bot.sendMessage).toHaveBeenCalledTimes(2);
  });
});
