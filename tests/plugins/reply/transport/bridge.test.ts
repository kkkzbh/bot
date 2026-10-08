import './fixtures/setup.js';
import { describe, expect, it, vi } from 'vitest';
import { parseQqVoiceBridgeRequest, sendVoiceByBridge } from '../../../../src/plugins/admin-api/voice-bridge.js';
import { createHarness } from './fixtures/harness.js';
import { createTestWav } from './fixtures/messages.js';

describe('desktop voice bridge', () => {
  it.each(['black', 'white'] as const)('reads Chinese in the selected %s voice while bot replies remain Japanese', async (style) => {
    const { bot, voiceRuntime } = createHarness({ pluginConfig: { voiceOutputLanguage: 'ja', voiceStyle: 'auto' } });
    const bodies: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(createTestWav());
    }));
    const request = parseQqVoiceBridgeRequest({
      chatType: 'private', targetId: 'u1', text: '不要担心，你好啊。', speaker: 'sakiko', language: 'zh', style,
    });

    const result = await sendVoiceByBridge({ bots: [bot], qqbotVoice: voiceRuntime } as never, request);

    expect(bodies).toEqual([{
      text: '不要担心，你好啊。', speaker: 'sakiko', language: 'zh', style, format: 'wav',
    }]);
    expect(result).toMatchObject({ ok: true, normalizedText: request.text, resolvedStyle: style });
    expect(voiceRuntime.voiceOutputLanguage).toBe('ja');
    expect(voiceRuntime.voiceStyle).toBe('auto');
    expect(bot.sendMessage).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ style: 'auto' }, 'invalid_style'],
    [{ style: undefined }, 'invalid_style'],
    [{ language: 'ja' }, 'invalid_language'],
    [{ language: undefined }, 'invalid_language'],
  ])('rejects an unspecified or unsupported desktop voice choice %j', (override, code) => {
    expect(() => parseQqVoiceBridgeRequest({
      chatType: 'private', targetId: 'u1', text: '你好', language: 'zh', style: 'black', ...override,
    })).toThrow(expect.objectContaining({ status: 400, code }));
  });

  it('reports the synthesis text limit without sending a message or echoing rejected input', async () => {
    const { bot, voiceRuntime } = createHarness();
    const text = '长'.repeat(242);
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      detail: [{ type: 'string_too_long', loc: ['body', 'text'], input: text, ctx: { max_length: 200 } }],
    }, { status: 422 })));

    const result = sendVoiceByBridge({ bots: [bot], qqbotVoice: voiceRuntime } as never, {
      chatType: 'private', targetId: 'u1', text, language: 'zh', style: 'black',
    });
    await expect(result).rejects.toMatchObject({
      status: 502, code: 'tts_failed',
      message: '语音文本最多 200 个字符，请缩短后重试。 TTS synthesis failed with HTTP 422.',
    });
    expect(bot.sendMessage).not.toHaveBeenCalled();
  });
});
