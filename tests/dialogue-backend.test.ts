import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  AIMessageChunk,
  HumanMessage,
  SystemMessage,
} from '@langchain/core/messages';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DialogueBackend } from '../src/plugins/reply/dialogue/backend.js';
import { replyFinalizerRequestRegistry } from '../src/plugins/reply/finalizer/tool.js';

vi.mock('koishi-plugin-chatluna/dialogue', () => ({
  projectDialogueTurn: vi.fn(async () => {}),
  mergeBuiltVariables: (vars: Record<string, unknown>, built: unknown) => {
    vars.built = built;
  },
  applyToolMask: (name: string, mask?: { deny: string[] }) =>
    !mask?.deny.includes(name),
  permitInternalContractTools: (mask: unknown) => mask,
}));
vi.mock('koishi-plugin-chatluna/llm-core/chain/prompt', () => ({
  ChatLunaChatPrompt: class {
    async formatMessages(arg: any) {
      return [
        new SystemMessage('Be conversational.'),
        arg.input,
        arg.after_user_message,
      ];
    }
  },
}));
vi.mock('koishi', () => ({ h: { parse: () => [] } }));
const dirs: string[] = [];
afterEach(async () => {
  replyFinalizerRequestRegistry.finish('turn');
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
async function harness(responses: AIMessageChunk[]) {
  await mkdir(join(process.cwd(), '.tmp'), { recursive: true });
  const dir = await mkdtemp(join(process.cwd(), '.tmp/dialogue-run-'));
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
  const backend = new DialogueBackend(ctx as never, say);
  await backend.migrate();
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
  it('initializes migrated contexts using the registered main model resolver', async () => {
    const h = await harness([new AIMessageChunk({ content: '', tool_calls: [{ name: 'qqbot_submit_reply', id: 'final', args: final }] })]);
    const ctx = h.ctx as any;
    ctx.database.get = async () => [h.conversation];
    ctx.chatluna.resolveModelBinding = vi.fn(async () => ({ mode: 'dedicated', model: 'test' }));
    ctx.chatluna.conversation = { getConversation: async () => h.conversation };
    const restarted = new DialogueBackend(ctx, h.say);
    await restarted.migrate();
    await restarted.chat(h.conversation as never, h.arg as never);
    expect(ctx.chatluna.resolveModelBinding).toHaveBeenCalledWith({ workload: 'main.chat' });
    expect(h.requests).toHaveLength(1);
    await restarted.dispose();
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
