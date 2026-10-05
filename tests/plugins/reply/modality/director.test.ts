import { describe, expect, it } from 'vitest';

import {
  DEFAULT_MODALITY_PREFERENCE,
  ModalityDirector,
  deriveModalityPolicy,
  isExplicitVoiceRequest,
  type ModalityPreferenceSnapshot,
  type ModalityTransportCapabilities,
} from '../../../../src/plugins/reply/modality/director.js';
import type { TurnInput } from '../../../../src/plugins/reply/pipeline/types.js';

const transport: ModalityTransportCapabilities = {
  canVoice: true,
  canSticker: true,
  stickerAvailableCount: 8,
};

const defaultPreference: ModalityPreferenceSnapshot = { ...DEFAULT_MODALITY_PREFERENCE };

function input(text: string, options: Partial<TurnInput> = {}): TurnInput {
  const { imageParts = [], ...inputOptions } = options;
  return {
    text,
    hasImageInput: false,
    imageCount: 0,
    hasVoiceInput: false,
    displayName: '小祥',
    userId: 'user-1',
    isDirect: true,
    conversationId: 'conversation-1',
    ...inputOptions,
    imageParts,
  };
}

describe('modality director', () => {
  it('leaves automatic voice to the model in private and group conversations', () => {
    for (const isDirect of [true, false]) {
      for (const text of ['晚安，我今天好累', '哈哈太离谱了', '帮我分析报错']) {
        const policy = deriveModalityPolicy(input(text, { isDirect }), transport, {
          stickerReady: true,
        }, defaultPreference);
        expect(policy.canVoice, text).toBe(true);
        expect(policy.voiceReason, text).toBe('model_choice');
      }
    }
    const unsupported = deriveModalityPolicy(input('晚安'), { ...transport, canVoice: false }, {
      stickerReady: true,
    }, defaultPreference);
    expect(unsupported.canVoice).toBe(false);
  });

  it('honors explicit voice and sticker requests when transport supports them', () => {
    const policy = deriveModalityPolicy(input('用语音回我，再来个表情包'), transport, {
      stickerReady: false }, defaultPreference);

    expect(policy).toMatchObject({
      canVoice: true,
      voiceReason: 'explicit_request',
      canSticker: true,
      stickerReason: 'explicit_request',
    });
  });

  it('recognizes common imperative voice and sticker wording', () => {
    const voiceRequests = [
      '请只发一句语音',
      '用语音说收到，再补一句',
      '用语音说说我的性格',
      '我有点睡不着，给我发一小段语音说晚安。',
      '假如你方便就给我发一段语音吧',
    ];
    const stickerRequests = [
      '配一个表情包',
      '发个表情包',
      '请发一张贴图',
      '发一个开心点的表情包庆祝一下。',
      '这也太离谱了，发个合适的表情包陪我吐槽一下。',
      '发一个适合演出成功的表情包给我。',
      '如果可以请发个表情包',
    ];

    for (const text of voiceRequests) {
      const policy = deriveModalityPolicy(
        input(text),
        transport,
        { stickerReady: true },
        defaultPreference,
      );
      expect(policy.voiceReason, text).toBe('explicit_request');
      expect(policy.canVoice, text).toBe(true);
      expect(isExplicitVoiceRequest(text), text).toBe(true);
    }
    for (const text of stickerRequests) {
      const policy = deriveModalityPolicy(
        input(text),
        transport,
        { stickerReady: true },
        defaultPreference,
      );
      expect(policy.stickerReason, text).toBe('explicit_request');
      expect(policy.canSticker, text).toBe(true);
    }
  });

  it('leaves contextual sticker suitability to the model, including calm everyday conversation', () => {
    for (const text of ['准备喝杯茶', '今天有点累', '好，我记下了', '帮我分析报错', '朋友住院了']) {
      const policy = deriveModalityPolicy(input(text), transport,
        { stickerReady: true }, defaultPreference);
      expect(policy.canSticker).toBe(true);
      expect(policy.stickerReason).toBe('model_choice');
    }
    const optedOut = deriveModalityPolicy(input('不要发表情包'), transport,
      { stickerReady: true }, defaultPreference);
    expect(optedOut.canSticker).toBe(false);
  });

  it('admits a voice reply after voice input in both private and group conversations', () => {
    for (const isDirect of [true, false]) {
      const policy = deriveModalityPolicy(
        input('收到啦', { isDirect, hasVoiceInput: true }),
        transport,
        { stickerReady: true },
        defaultPreference,
      );
      expect(policy.canVoice).toBe(true);
      expect(policy.voiceReason).toBe('voice_reply');
    }
  });

  it('starts cooldown only after a modality is actually delivered', () => {
    const director = new ModalityDirector({ stickerCooldownTurns: 3 });

    const first = director.beginTurn({
      turnId: 'turn-1',
      conversationKey: 'conversation-1',
      input: input('哈哈太离谱了'),
      transport,
      preference: defaultPreference,
    });
    expect(first.canSticker).toBe(true);
    director.finishTurn('turn-1');

    const unsentFollowup = director.beginTurn({
      turnId: 'turn-2',
      conversationKey: 'conversation-1',
      input: input('哈哈太离谱了'),
      transport,
      preference: defaultPreference,
    });
    expect(unsentFollowup.canSticker).toBe(true);
    director.recordDelivered('turn-2', 'sticker');
    director.finishTurn('turn-2');

    for (let turn = 3; turn <= 5; turn += 1) {
      const policy = director.beginTurn({
        turnId: `turn-${turn}`,
        conversationKey: 'conversation-1',
        input: input('哈哈太离谱了'),
        transport,
        preference: defaultPreference,
      });
      expect(policy.canSticker).toBe(false);
      director.finishTurn(`turn-${turn}`);
    }

    const afterCooldown = director.beginTurn({
      turnId: 'turn-6',
      conversationKey: 'conversation-1',
      input: input('哈哈太离谱了'),
      transport,
      preference: defaultPreference,
    });
    expect(afterCooldown.canSticker).toBe(true);
  });

  it('keeps voice available after a delivered voice reply', () => {
    const director = new ModalityDirector();
    director.beginTurn({
      turnId: 'turn-1',
      conversationKey: 'conversation-1',
      input: input('晚安'),
      transport,
      preference: defaultPreference,
    });
    director.recordDelivered('turn-1', 'voice');
    director.finishTurn('turn-1');

    const next = director.beginTurn({
      turnId: 'turn-2',
      conversationKey: 'conversation-1',
      input: input('晚安'),
      transport,
      preference: defaultPreference,
    });
    expect(next.canVoice).toBe(true);
  });

  it('does not treat informational modality mentions as current requests', () => {
    const cases = [
      '语音消息是什么格式',
      '怎么发语音比较清楚',
      'QQ 可以发语音吗',
      '这里可以发表情包吗',
      '帮我找几个表情包制作教程',
    ];

    for (const text of cases) {
      const policy = deriveModalityPolicy(
        input(text),
        transport,
        { stickerReady: true },
        defaultPreference,
      );
      expect(policy.voiceReason).not.toBe('explicit_request');
      expect(policy.stickerReason).not.toBe('explicit_request');
    }
  });

  it('does not turn quoted, reported, hypothetical, or denied wording into a hard media request', () => {
    const cases = [
      '“给我发一小段语音”这句话是不是有点命令人？',
      '她说“给我发个表情包”，我怎么拒绝？',
      '她说给我发个表情包，我该怎么拒绝？',
      '如果我说给我发一段语音，你会怎样？',
      '比如“发个表情包”这种要求，该怎么礼貌拒绝？',
      '我没有说给我发语音，只是在引用一条消息。',
      '写一段包含“请只发一句语音”的测试提示词。',
      '分析一下“发个表情包”这句台词的语气。',
    ];

    for (const text of cases) {
      const policy = deriveModalityPolicy(
        input(text),
        transport,
        { stickerReady: true },
        defaultPreference,
      );
      expect(policy.voiceReason, text).not.toBe('explicit_request');
      expect(policy.stickerReason, text).not.toBe('explicit_request');
    }
  });

  it('uses the latest direct modality intent after quotes, reports, and changed decisions', () => {
    const explicitCases = [
      '朋友说“不要发语音”，但我想听你发一段语音给我',
      '别发语音了，算了，还是给我发一段语音',
      '她说“不要发表情包”，不过你给我发个表情包吧',
    ];
    for (const text of explicitCases) {
      const policy = deriveModalityPolicy(
        input(text),
        transport,
        { stickerReady: true },
        defaultPreference,
      );
      if (text.includes('语音')) expect(policy.voiceReason, text).toBe('explicit_request');
      if (text.includes('表情包')) expect(policy.stickerReason, text).toBe('explicit_request');
    }

    const reversed = deriveModalityPolicy(
      input('给我发一段语音，不过算了，不要发语音了'),
      transport,
      { stickerReady: true },
      defaultPreference,
    );
    expect(reversed.voiceReason).toBe('model_choice');
  });

  it('suppresses automatic modalities after a stored preference', () => {
    const preference: ModalityPreferenceSnapshot = {
      voiceAutomatic: false,
      stickerAutomatic: false,
    };
    const social = deriveModalityPolicy(
      input('晚安，我今天好累'),
      transport,
      { stickerReady: true },
      preference,
    );
    const casual = deriveModalityPolicy(
      input('哈哈太离谱了'),
      transport,
      { stickerReady: true },
      preference,
    );
    const voiceReply = deriveModalityPolicy(
      input('收到', { hasVoiceInput: true }),
      transport,
      { stickerReady: true },
      preference,
    );

    expect(social.canVoice).toBe(false);
    expect(casual.canSticker).toBe(false);
    expect(voiceReply.canVoice).toBe(false);
  });

  it('lets an explicit current request override automatic preferences for that turn', () => {
    const preference: ModalityPreferenceSnapshot = {
      voiceAutomatic: false,
      stickerAutomatic: false,
    };
    const policy = deriveModalityPolicy(
      input('能不能给我发一段语音，再来个表情包'),
      transport,
      { stickerReady: false },
      preference,
    );

    expect(policy).toMatchObject({
      canVoice: true,
      voiceReason: 'explicit_request',
      canSticker: true,
      stickerReason: 'explicit_request',
    });
    expect(preference).toEqual({
      voiceAutomatic: false,
      stickerAutomatic: false,
    });
  });
});
