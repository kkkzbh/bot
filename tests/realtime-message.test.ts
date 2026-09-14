import { afterEach, describe, expect, it, vi } from 'vitest';
import { apply, inject } from '../src/plugins/realtime-message/index.js';
import { realtimeMessageCache, buildGroupScopeKey } from '../src/plugins/realtime-message/cache.js';
import { REALTIME_MESSAGE_HISTORY_TOOL } from '../src/plugins/realtime-message/tool.js';

vi.mock('koishi', () => {
  type MockSchemaNode = {
    default: () => MockSchemaNode;
    description: () => MockSchemaNode;
    min: () => MockSchemaNode;
    max: () => MockSchemaNode;
    role: () => MockSchemaNode;
  };

  const createSchemaNode = (): MockSchemaNode => ({
    default: () => createSchemaNode(),
    description: () => createSchemaNode(),
    min: () => createSchemaNode(),
    max: () => createSchemaNode(),
    role: () => createSchemaNode(),
  });

  class MockLogger {
    info(): void {}
    warn(): void {}
  }

  const parseAttrs = (input: string) => {
    const attrs: Record<string, string> = {};
    for (const matched of input.matchAll(/(\w+)="([^"]*)"/g)) {
      attrs[matched[1]] = matched[2];
    }
    return attrs;
  };

  const parse = (content: string) => {
    const elements: Array<{ type: string; attrs: Record<string, string>; children: never[] }> = [];
    const pattern = /<(audio|at)\b([\s\S]*?)\/>/gi;
    let lastIndex = 0;
    let matched: RegExpExecArray | null;

    while ((matched = pattern.exec(content))) {
      const text = content.slice(lastIndex, matched.index);
      if (text) {
        elements.push({ type: 'text', attrs: { content: text }, children: [] });
      }
      elements.push({ type: matched[1], attrs: parseAttrs(matched[2] ?? ''), children: [] });
      lastIndex = pattern.lastIndex;
    }

    const tail = content.slice(lastIndex);
    if (tail) {
      elements.push({ type: 'text', attrs: { content: tail }, children: [] });
    }

    return elements;
  };

  return {
    Context: class {},
    Logger: MockLogger,
    Schema: {
      object: () => createSchemaNode(),
      boolean: () => createSchemaNode(),
      string: () => createSchemaNode(),
      natural: () => createSchemaNode(),
      number: () => createSchemaNode(),
      array: () => createSchemaNode(),
      union: () => createSchemaNode(),
      const: () => createSchemaNode(),
    },
    h: {
      parse,
      audio: (src: string) => ({
        toString: () => `<audio src="${src}"/>`,
      }),
    },
  };
});

function session(id: string, content: string, extra: Record<string, unknown> = {}) {
  return { platform: 'onebot', bot: { selfId: 'bot-1' }, guildId: '100', channelId: '100',
    isDirect: false, userId: 'u1', username: '甲', messageId: id, content,
    stripped: { content }, elements: [], ...extra };
}
function harness() {
  let capture: any;
  let enabled = true;
  const tools = new Map<string, any>();
  const ctx: any = {
    provide: vi.fn(), set(name: string, value: unknown) { this[name] = value; },
    middleware(fn: unknown) { capture = fn; }, on: vi.fn(),
    featurePolicy: { resolveFeatureEnabled: async () => enabled },
    chatluna: { platform: { registerTool(name: string, tool: unknown) {
      tools.set(name, tool); return () => tools.delete(name);
    } } },
  };
  apply(ctx, { tokenBudget: 6000 });
  return { ctx, tools, capture: (input: unknown) => capture(input, async () => {}),
    disable() { enabled = false; } };
}
afterEach(() => { realtimeMessageCache.clear(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
function stubVoiceRuntimeEnv(overrides: Record<string, string> = {}): void {
  const values = {
    QQ_VOICE_INPUT_ENABLED: 'true',
    QQ_VOICE_OUTPUT_ENABLED: 'true',
    QQ_VOICE_ASR_BASE_URL: 'http://127.0.0.1:8081',
    QQ_VOICE_ASR_API_KEY: 'voice-token',
    QQ_VOICE_TTS_BASE_URL: 'http://127.0.0.1:8082',
    QQ_VOICE_TTS_API_KEY: 'tts-token',
    QQ_VOICE_OUTPUT_LANGUAGE: 'zh',
    QQ_VOICE_INPUT_MAX_SECONDS: '60',
    QQ_VOICE_OUTPUT_MAX_WORDS: '80',
    QQ_VOICE_OUTPUT_MAX_SECONDS: '45',
    QQ_VOICE_TRANSCRIBE_TIMEOUT_MS: '45000',
    QQ_VOICE_SYNTH_TIMEOUT_MS: '300000',
    QQBOT_REPLY_COLLECT_WINDOW_MS: '400',
    QQBOT_REPLY_MAX_PENDING_INPUTS: '8',
    ...overrides,
  };
  for (const [key, value] of Object.entries(values)) {
    vi.stubEnv(key, value);
  }
}


function createSession(overrides: Record<string, unknown>) { return session(String(overrides.messageId ?? 'msg'), String(overrides.content ?? ''), overrides); }
describe('group realtime collection', () => {
  it('captures voice transcript when ASR is available', async () => {
    stubVoiceRuntimeEnv();
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === 'https://example.com/input.amr') {
        return new Response(Uint8Array.from([1, 2, 3]), { status: 200 });
      }
      if (url === 'http://127.0.0.1:8081/transcribe' && init?.method === 'POST') {
        return Response.json({ text: '转写内容', durationMs: 1_500 });
      }
      throw new Error(`unexpected fetch: ${url}`);
    }));

    const { capture: middleware } = harness();
    const session = createSession({
      userId: 'u11',
      messageId: 'msg-voice-1',
      content: '<audio src="https://example.com/input.amr"/>补充说明',
      stripped: { content: '补充说明' },
    });

    await middleware(session);

    expect(realtimeMessageCache.get(buildGroupScopeKey(session) ?? '')).toEqual([
      expect.objectContaining({
        messageId: 'msg-voice-1',
        text: '补充说明',
        voiceTranscript: '转写内容',
        modalities: ['text', 'voice'],
      }),
    ]);
  });

  it('skips voice realtime cache entries when the ASR runtime is unavailable', async () => {
    stubVoiceRuntimeEnv({ QQ_VOICE_ASR_BASE_URL: '' });

    const { capture: middleware } = harness();
    const session = createSession({
      userId: 'u12',
      messageId: 'msg-voice-skip',
      content: '<audio src="https://example.com/input.amr"/>',
      stripped: { content: '' },
    });

    await middleware(session);

    expect(realtimeMessageCache.get(buildGroupScopeKey(session) ?? '')).toEqual([]);
  });


  it('collects group speech, excludes the bot and private conversations, and exposes the window service', async () => {
    const h = harness();
    await h.capture(session('one', '先去吃饭'));
    await h.capture(session('bot', '机器人', { userId: 'bot-1' }));
    await h.capture(session('private', '私聊', { isDirect: true }));
    expect(realtimeMessageCache.get('onebot:bot-1:group:100').map(x => x.text)).toEqual(['先去吃饭']);
    expect(h.ctx.realtimeWindow.consume).toBeTypeOf('function');
    expect(h.tools.has(REALTIME_MESSAGE_HISTORY_TOOL)).toBe(true);
  });
  it('clears the group when collection is disabled', async () => {
    const h = harness();
    await h.capture(session('one', '旧消息'));
    h.disable();
    await h.capture(session('two', '关闭后'));
    expect(realtimeMessageCache.get('onebot:bot-1:group:100')).toEqual([]);
  });
  it('rejects a missing window budget', () => {
    expect(() => apply({} as never)).toThrow('tokenBudget');
  });
});
