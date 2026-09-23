import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  AIMessageChunk,
  HumanMessage,
  SystemMessage,
} from '@langchain/core/messages';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DynamicStructuredTool } from '@langchain/core/tools';
import { z } from 'zod';
import { createRealtimeWindow } from '../src/plugins/realtime-message/window.js';
import { realtimeMessageCache } from '../src/plugins/realtime-message/cache.js';
import { DialogueBackend } from '../src/plugins/reply/dialogue/backend.js';
import { replyFinalizerRequestRegistry } from '../src/plugins/reply/finalizer/tool.js';

vi.mock('koishi-plugin-chatluna/dialogue', () => ({
  ChatLunaChatPrompt: class {
    async formatMessages(arg: any) { return [new SystemMessage('Be conversational.'), new HumanMessage({ content: String(arg.variables.built.requestId), additional_kwargs: { qqbot_context: { ttl: 'turn' } } }), arg.input]; }
  },
  projectDialogueTurn: vi.fn(async () => {}),
  mergeBuiltVariables: (vars: Record<string, unknown>, built: unknown) => {
    vars.built = built;
  },
  applyToolMask: (name: string, mask?: { deny: string[] }) =>
    !mask?.deny.includes(name),
  permitInternalContractTools: (mask: unknown) => mask,
}));
vi.mock('koishi', () => ({ h: { parse: () => [] } }));
const dirs: string[] = [];
afterEach(async () => {
  replyFinalizerRequestRegistry.finish('turn');
  replyFinalizerRequestRegistry.finish('next');
  realtimeMessageCache.clear();
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});
const final = {
  result: {
    decision: 'reply',
    messages: [{ type: 'message', content: '当然可以。' }],
    voice_message: null,
    meme_message: null,
  },
};
async function harness(responses: AIMessageChunk[], sendFile?: (arg: any, file: { url: string; name: string }) => Promise<boolean>) {
  await mkdir(join(process.cwd(), '.runtime/tmp'), { recursive: true });
  const dir = await mkdtemp(join(process.cwd(), '.runtime/tmp/dialogue-run-'));
  dirs.push(dir);
  const requests: Array<{ messages: any[]; options: any }> = [];
  const model = {
    modelName: 'test',
    getModelMaxContextSize: () => 128000,
    invocationParams: () => ({ maxTokens: 4096 }),
    getNumTokens: async (text: string) => Math.ceil(text.length / 4),
    async *streamPrepared(messages: any[], options: any) {
      requests.push({ messages, options });
      const response = responses.shift();
      if (!response) throw new Error('Unexpected model call');
      yield { message: response };
    },
  };
  const tools = new Map<string, any>();
  const ctx = {
    baseDir: dir,
    database: { get: async () => [] },
    parallel: vi.fn(async () => {}),
    logger: { info: vi.fn(), warn: vi.fn() },
    chatluna: {
      createChatModel: async () => ({ value: model }),
      preset: {
        getContextPreset: () => ({ value: { displayName: 'friend' } }),
      },
      platform: {
        resolveToolMask: async () => undefined,
        getTools: () => ({ value: [...tools.keys()] }),
        getTool: (name: string) => tools.get(name),
      },
    },
  };
  const say = vi.fn(async () => true);
  const backend = new DialogueBackend(ctx as never, say, undefined, sendFile);
  backend.start();
  await backend.store.initialize(
    'conversation',
    'test:wire-v1',
    [],
    async () => 1,
  );
  replyFinalizerRequestRegistry.begin('turn', {
    canVoice: false,
    canMeme: false,
    explicitVoiceRequested: false,
    explicitMemeRequested: false,
    hasImageAssetRef: () => false,
  });
  const arg = {
    message: new HumanMessage('聊聊吧'),
    session: { platform: 'onebot', userId: 'u', channelId: 'g' },
    requestId: 'turn',
    presetResolution: { presetId: 'friend', source: 'conversation', bindingKey: 'main.chat' },
    conversationId: 'conversation',
    events: {},
    stream: false,
    onRequestBoundaryPersisted: vi.fn(),
    onAgentEvent: vi.fn(),
  };
  const conversation = { id: 'conversation', model: 'test', preset: 'friend' };
  return { backend, say, requests, tools, arg, conversation, ctx };
}
describe('natural dialogue execution', () => {
  it('archives ambient images before they enter persistent model context', async () => {
    const h = await harness([new AIMessageChunk({ content: '',
      tool_calls: [{ name: 'qqbot_submit_reply', id: 'final-image', args: final }] })]);
    Object.assign(h.arg.session, { bot: { selfId: 'bot' }, guildId: 'g', messageId: 'activate' });
    realtimeMessageCache.append('onebot:bot:group:g', {
      messageId: 'ambient-image', groupScopeKey: 'onebot:bot:group:g', userId: 'other', speakerName: '乙',
      capturedAt: 1000, modalities: ['image'], text: '刚拍的', imageUrls: ['https://example.com/temporary'],
      voiceTranscript: null, sessionSnapshot: h.arg.session,
    });
    const archive = vi.fn(async () => [{ refId: 'att_group', kind: 'image' }]);
    Object.assign(h.ctx, {
      realtimeWindow: createRealtimeWindow(6000, async () => true),
      qqbotAttachment: {
        archiveMessageAttachments: archive,
        rewriteArchivedInputMessage: async (message: HumanMessage, refs: unknown) => {
          (message.content as any[]).find(part => part.type === 'image_url').image_url.url = 'data:image/png;base64,aGVsbG8=';
          message.additional_kwargs.qqbot_attachment_refs = refs;
        },
      },
    });
    await h.backend.chat(h.conversation as never, h.arg as never);
    expect(archive).toHaveBeenCalledOnce();
    const live = await h.backend.store.read('conversation');
    const group = live!.items.find(item => item.id.startsWith('group:'))!;
    expect((group.message.data.content as unknown as any[]).find(part => part.type === 'image_url').image_url.url).toBe('data:image/png;base64,aGVsbG8=');
    expect(JSON.stringify(group.message.data.content)).toContain('att_group');
    expect(JSON.stringify(h.requests[0].messages)).not.toContain('https://example.com/temporary');
    await h.backend.dispose();
  });

  it('consumes ambient group speech once and appends future turns behind the same non-compacted prefix', async () => {
    const h = await harness([1, 2].map(n => new AIMessageChunk({ content: '',
      tool_calls: [{ name: 'qqbot_submit_reply', id: `final-${n}`, args: final }] })));
    Object.assign(h.arg.session, { bot: { selfId: 'bot' }, guildId: 'g', messageId: 'activate' });
    for (let n = 0; n < 30; n++) realtimeMessageCache.append('onebot:bot:group:g', {
      messageId: `ambient-${n}`, groupScopeKey: 'onebot:bot:group:g', userId: 'other', speakerName: '乙',
      capturedAt: 1000 + n, modalities: ['text'], text: `群聊内容 ${n}`, imageUrls: [], voiceTranscript: null,
      sessionSnapshot: h.arg.session,
    });
    Object.assign(h.ctx, { realtimeWindow: createRealtimeWindow(6000, async () => true) });
    await h.backend.chat(h.conversation as never, h.arg as never);
    expect(realtimeMessageCache.get('onebot:bot:group:g')).toEqual([]);
    const first = h.requests[0].messages;
    expect(first.filter(message => String(message.content).includes('群聊内容'))).toHaveLength(30);
    expect(first.at(-2).content).toBe('聊聊吧');
    await h.backend.reconcile('conversation', 'turn', '当然可以。', 'retain_request');
    replyFinalizerRequestRegistry.begin('next', replyFinalizerRequestRegistry.get('turn')!);
    await h.backend.chat(h.conversation as never, { ...h.arg, requestId: 'next', message: new HumanMessage('接着聊') } as never);
    const wire = (messages: any[]) => messages.map(message => ({ role: message.getType(), content: message.content }));
    expect(wire(h.requests[1].messages.slice(0, first.length - 1))).toEqual(wire(first.slice(0, -1)));
    expect(h.requests[1].messages.filter(message => String(message.content).includes('群聊内容'))).toHaveLength(30);
  });

  it('resolves search references in speech and information blocks before delivery', async () => {
    const h = await harness([
      new AIMessageChunk({ content: '', tool_calls: [
        { name: 'qqbot_say', id: 'speech', args: { text: '查到官方说明 [turn0search0]' } },
      ] }),
      new AIMessageChunk({ content: '', tool_calls: [
        { name: 'qqbot_submit_reply', id: 'final', args: { result: {
          ...final.result,
          messages: [
            { type: 'message', content: '适合单机读写并发 [turn0search0]' },
            { type: 'structured_block', content: '适用场景\n- 本地服务 [turn0search0]\n- 桌面应用' },
          ],
        } } },
      ] }),
    ]);
    const assembleCitations = vi.fn(async (_conversationId: string, text: string) => ({
      text: text.replaceAll('[turn0search0]', 'https://sqlite.org/wal.html'),
    }));
    Object.assign(h.ctx, { chatluna_web: { assembleCitations } });
    const result = await h.backend.chat(h.conversation as never, h.arg as never);
    expect(h.say).toHaveBeenCalledWith(h.arg, '查到官方说明 https://sqlite.org/wal.html');
    expect(assembleCitations.mock.calls.map(([id]) => id)).toEqual([
      'conversation', 'conversation', 'conversation',
    ]);
    expect(result.content).toContain('https://sqlite.org/wal.html');
    expect(result.content).not.toContain('[turn0search0]');
    expect(result.content).toContain('structured_block');
  });

  it('finishes ordinary chat in one model request without filler speech', async () => {
    const h = await harness([
      new AIMessageChunk({
        content: '',
        tool_calls: [{ name: 'qqbot_submit_reply', id: 'final', args: final }],
      }),
    ]);
    const result = await h.backend.chat(
      h.conversation as never,
      h.arg as never,
    );
    expect(result.content).toContain('CHAT_REPLY_V1');
    expect(h.requests).toHaveLength(1);
    expect(h.say).not.toHaveBeenCalled();
    expect(h.arg.onRequestBoundaryPersisted).toHaveBeenCalledOnce();
    await h.backend.reconcile(
      'conversation',
      'turn',
      '当然可以。',
      'retain_request',
    );
    expect(
      h.backend.store
        .messages((await h.backend.store.read('conversation'))!)
        .map((msg) => msg.content),
    ).toEqual(['聊聊吧', '当然可以。']);
  });
  it('merges adjacent final utterances from one response into one outgoing message', async () => {
    const h = await harness([new AIMessageChunk({ content: '', tool_calls: [{ name: 'qqbot_submit_reply', id: 'final', args: { result: { ...final.result, messages: [{ type: 'message', content: '小蓝这个名字很合适。' }, { type: 'message', content: '希望你们能一起弹出喜欢的音乐。' }] } } }] })]);
    const result = await h.backend.chat(h.conversation as never, h.arg as never);
    expect(String(result.content).match(/BEGIN message/g)).toHaveLength(1);
    expect(String(result.content)).toContain('小蓝这个名字很合适。');
    expect(String(result.content)).toContain('希望你们能一起弹出喜欢的音乐。');
    expect(h.requests).toHaveLength(1);
  });
  it('associates context and usage with the same positive call identity and resolved preset', async () => {
    const h = await harness([new AIMessageChunk({ content: '', tool_calls: [{ name: 'qqbot_submit_reply', id: 'final', args: final }], usage_metadata: { input_tokens: 100, output_tokens: 20, total_tokens: 120 } })]);
    await h.backend.chat(h.conversation as never, h.arg as never);
    await h.backend.dispose();
    const context = h.ctx.parallel.mock.calls.find((call: any[]) => call[0] === 'chatluna/model-context') as any;
    const usage = h.ctx.parallel.mock.calls.find((call: any[]) => call[0] === 'chatluna/model-usage') as any;
    expect(context[1].presetResolution).toEqual(h.arg.presetResolution);
    expect(context[1].presetId).toBe('friend');
    expect(context[1].callOrdinal).toBeGreaterThan(0);
    expect(usage[1].context).toMatchObject({ callId: context[1].callId, callOrdinal: context[1].callOrdinal });
  });
  it('says model-authored content and continues with the confirmed utterance in context', async () => {
    const h = await harness([
      new AIMessageChunk({
        content: 'private draft',
        tool_calls: [
          {
            name: 'qqbot_say',
            id: 'say',
            args: { text: '听起来今天确实不容易。' },
          },
        ],
      }),
      new AIMessageChunk({
        content: '',
        tool_calls: [{ name: 'qqbot_submit_reply', id: 'final', args: final }],
      }),
    ]);
    await h.backend.chat(h.conversation as never, h.arg as never);
    expect(h.say).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      '听起来今天确实不容易。',
    );
    expect(h.requests).toHaveLength(2);
    expect(
      h.requests[1].messages.some(
        (msg) =>
          typeof msg.content === 'string' &&
          msg.content.includes(
            'Confirmed sent to the user: 听起来今天确实不容易。',
          ),
      ),
    ).toBe(true);
    expect(h.requests[1].options.tools.map((tool: any) => tool.name)).toEqual([
      'qqbot_read_artifact',
      'qqbot_say',
      'qqbot_submit_reply',
    ]);
  });
  it('stops the loop after ambiguous speech delivery without retrying or finishing', async () => {
    const h = await harness([
      new AIMessageChunk({
        content: '',
        tool_calls: [
          { name: 'qqbot_say', id: 'say', args: { text: '那确实让人难受。' } },
        ],
      }),
    ]);
    h.say.mockRejectedValueOnce(new Error('delivery outcome unknown'));
    await expect(
      h.backend.chat(h.conversation as never, h.arg as never),
    ).rejects.toThrow('delivery outcome unknown');
    expect(h.say).toHaveBeenCalledOnce();
    expect(h.requests).toHaveLength(1);
  });
  it('provides business tools with an execution identity, session and cancellation signal', async () => {
    const h = await harness([
      new AIMessageChunk({ content: '', tool_calls: [{ name: 'lookup', id: 'lookup-call', args: {} }] }),
      new AIMessageChunk({ content: '', tool_calls: [{ name: 'qqbot_submit_reply', id: 'final', args: final }] }),
    ]);
    let identity: string | undefined;
    const tool = new DynamicStructuredTool({ name: 'lookup', description: 'Read a fact', schema: z.object({}), func: async (_input, manager, config) => {
      identity = manager?.runId;
      expect(config?.configurable?.conversationId).toBe('conversation');
      expect(config?.configurable?.session).toBe(h.arg.session);
      expect(config?.signal?.aborted).toBe(false);
      return 'verified fact';
    } });
    h.tools.set('lookup', { name: 'lookup', selector: () => true, meta: { execution: { readOnly: true } }, createTool: () => tool });
    await h.backend.chat(h.conversation as never, h.arg as never);
    expect(identity).toMatch(/^[a-f0-9-]{36}$/);
    expect(await h.backend.store.readEvent('conversation', 'turn:tool-start:0:0')).toMatchObject({ executionId: identity, call: { id: 'lookup-call' } });
    expect(h.requests[1].messages.some(message => message.tool_call_id === 'lookup-call' && message.content === 'verified fact')).toBe(true);
  });
  it('rejects a tool outside the allowed set before it can execute', async () => {
    const h = await harness([
      new AIMessageChunk({
        content: '',
        tool_calls: [{ name: 'forbidden', id: 'call', args: {} }],
      }),
    ]);
    await expect(
      h.backend.chat(h.conversation as never, h.arg as never),
    ).rejects.toThrow('unavailable');
    expect(h.say).not.toHaveBeenCalled();
  });
  it('propagates cancellation before any model or tool action', async () => {
    const h = await harness([]);
    const signal = AbortSignal.abort(new Error('stop'));
    await expect(
      h.backend.chat(h.conversation as never, { ...h.arg, signal } as never),
    ).rejects.toThrow('stop');
    expect(h.requests).toHaveLength(0);
  });
});

it('passes actual visual tool output into the next model request', async () => {
  const h = await harness([
    new AIMessageChunk({ content: '', tool_calls: [{ id: 'view', name: 'file_read', args: {} }] }),
    new AIMessageChunk({ content: '', tool_calls: [{ id: 'final', name: 'qqbot_submit_reply', args: final }] }),
  ]);
  const image = { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } };
  h.tools.set('file_read', { name: 'file_read', selector: () => true, createTool: () => new DynamicStructuredTool({
    name: 'file_read', description: 'Read image', schema: z.object({}), func: async () => [image],
  }) });
  await h.backend.chat(h.conversation as never, h.arg as never);
  expect(h.requests[1].messages.find(m => m.getType() === 'tool').content).toEqual([image]);
});

it('publishes files through current-turn delivery and stops after a failed upload', async () => {
  const sendFile = vi.fn().mockResolvedValueOnce(true).mockRejectedValueOnce(new Error('upload outcome unknown'));
  const h = await harness([new AIMessageChunk({ content: '', tool_calls: [{ id: 'publish', name: 'file_publish', args: { paths: ['/workspace/a.txt', '/workspace/b.txt'] } }] })], sendFile);
  const publishFile = vi.fn(async () => [{ url: 'https://storage/a', name: 'a.txt' }, { url: 'https://storage/b', name: 'b.txt' }]);
  Object.assign(h.ctx, { chatluna_agent: { computer: { publishFile } } });
  h.tools.set('file_publish', { name: 'file_publish', selector: () => true });
  await expect(h.backend.chat(h.conversation as never, h.arg as never)).rejects.toThrow('upload outcome unknown');
  expect(sendFile).toHaveBeenCalledTimes(2);
  expect(sendFile.mock.calls[0]).toEqual([h.arg, { url: 'https://storage/a', name: 'a.txt' }]);
  expect(h.requests).toHaveLength(1);
});
