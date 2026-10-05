import './fixtures/setup.js';
import { describe, expect, it, vi } from 'vitest';
import { createHarness } from './fixtures/harness.js';
import { createSession } from './fixtures/messages.js';

describe('reply transport / input', () => {
  it('transcribes first incoming audio and merges it into session content', async () => {
    const { inbound, bot } = createHarness();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === 'https://example.com/input.amr') {
        return new Response(Uint8Array.from([1, 2, 3]), { status: 200 });
      }
      if (url === 'http://127.0.0.1:8081/transcribe' && init?.method === 'POST') {
        return Response.json({ text: '转写内容', language: 'zh', durationMs: 1_500 });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const session = createSession(bot, {
      content: '<audio src="https://example.com/input.amr"/>补充说明',
      strippedContent: '补充说明',
    });

    const result = await inbound(session, async () => session.content);
    expect(result).toBe('补充说明\n转写内容');
    expect(session.content).toBe('补充说明\n转写内容');
    expect(session.state.qqVoice).toEqual({
      transcript: '转写内容',
      durationMs: 1_500,
      source: 'src',
    });
  });

  it('replaces a voice-only message with its transcript so ChatLuna does not read the audio again', async () => {
    const { inbound, bot } = createHarness();
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === 'https://example.com/input.amr') return new Response(Uint8Array.from([1, 2, 3]), { status: 200 });
      if (url === 'http://127.0.0.1:8081/transcribe' && init?.method === 'POST') {
        return Response.json({ text: '转写内容', language: 'zh', durationMs: 1_500 });
      }
      throw new Error(`unexpected fetch: ${url}`);
    }));
    // Koishi joins every non-mention element into stripped content, including the voice itself.
    const session = createSession(bot, {
      content: '<audio src="https://example.com/input.amr"/>',
      strippedContent: '<audio src="https://example.com/input.amr"/>',
    });

    await inbound(session, async () => session.content);

    expect(session.content).toBe('转写内容');
  });

  it('skips ordinary group voice input outside the natural trigger whitelist before ASR', async () => {
    const { inbound, bot } = createHarness({
      naturalTriggerGroups: ['group-100'],
    });
    const fetchMock = vi.fn(async () => {
      throw new Error('ASR should not run');
    });
    vi.stubGlobal('fetch', fetchMock);
    const session = createSession(bot, {
      channelId: 'group-999',
      guildId: 'group-999',
      content: '<audio src="https://example.com/input.amr"/>',
      strippedContent: '',
    });
    const next = vi.fn(async () => 'next-chain');

    await expect(inbound(session, next)).resolves.toBe('next-chain');

    expect(next).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(bot.sendMessage).not.toHaveBeenCalled();
    expect(session.content).toBe('<audio src="https://example.com/input.amr"/>');
    expect(session.state.qqVoice).toBeUndefined();
  });

  it('skips whitelisted group voice input when natural voice admission is disabled', async () => {
    const { inbound, bot } = createHarness({
      naturalTriggerVoiceAdmissionEnabled: false,
      naturalTriggerGroups: ['group-100'],
    });
    const fetchMock = vi.fn(async () => {
      throw new Error('ASR should not run');
    });
    vi.stubGlobal('fetch', fetchMock);
    const session = createSession(bot, {
      content: '<audio src="https://example.com/input.amr"/>',
      strippedContent: '',
    });

    await expect(inbound(session, async () => 'next-chain')).resolves.toBe('next-chain');

    expect(fetchMock).not.toHaveBeenCalled();
    expect(bot.sendMessage).not.toHaveBeenCalled();
    expect(session.state.qqVoice).toBeUndefined();
  });

  it('handles explicitly addressed group voice input outside the natural trigger whitelist', async () => {
    const { inbound, bot } = createHarness({
      naturalTriggerGroups: ['group-100'],
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === 'https://example.com/input.amr') {
        return new Response(Uint8Array.from([1, 2, 3]), { status: 200 });
      }
      if (url === 'http://127.0.0.1:8081/transcribe' && init?.method === 'POST') {
        return Response.json({ text: '转写内容', language: 'zh', durationMs: 1_500 });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const session = createSession(bot, {
      channelId: 'group-999',
      guildId: 'group-999',
      content: '<at id="bot-1" name="小祥"/><audio src="https://example.com/input.amr"/>',
      strippedContent: '',
      elements: [
        { type: 'at', attrs: { id: 'bot-1', name: '小祥' }, children: [] },
        { type: 'audio', attrs: { src: 'https://example.com/input.amr' }, children: [] },
      ],
    });

    await expect(inbound(session, async () => session.content)).resolves.toBe('@小祥\n转写内容');

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(session.state.qqVoice).toEqual({
      transcript: '转写内容',
      durationMs: 1_500,
      source: 'src',
    });
  });
});
