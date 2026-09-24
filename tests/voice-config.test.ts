import { describe, expect, it } from 'vitest';
import { readConfiguredPlugins } from './koishi-config.js';

describe('qq voice config wiring', () => {
  it('loads the qq-voice plugin before group trigger and chatluna', () => {
    const plugins = readConfiguredPlugins();
    const pluginOrder = Object.keys(plugins);
    const voiceIndex = pluginOrder.indexOf('@qqbot/reply:voice');
    const triggerIndex = pluginOrder.indexOf('@qqbot/triggers-group-natural:natural-trigger');
    const chatlunaIndex = pluginOrder.indexOf('chatluna:chat');
    const commonIndex = pluginOrder.indexOf('chatluna-plugin-common:common-tools');

    expect(voiceIndex).toBeGreaterThanOrEqual(0);
    expect(triggerIndex).toBeGreaterThan(voiceIndex);
    expect(chatlunaIndex).toBeGreaterThan(triggerIndex);
    expect(commonIndex).toBeGreaterThan(chatlunaIndex);

    expect(plugins['@qqbot/reply:voice']).toMatchObject({
      asrBaseUrl: "${{ env.QQ_VOICE_ASR_BASE_URL || '' }}",
      ttsBaseUrl: "${{ env.QQ_VOICE_TTS_BASE_URL || '' }}",
      voiceOutputLanguage: '${{ env.QQ_VOICE_OUTPUT_LANGUAGE }}',
      replyInterruptCollectWindowMs: '${{ +env.QQBOT_REPLY_COLLECT_WINDOW_MS || 400 }}',
      replyInterruptMaxPendingInputs: '${{ +env.QQBOT_REPLY_MAX_PENDING_INPUTS || 8 }}',
    });
  });
});
