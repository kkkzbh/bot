vi.mock('koishi', async () => { const { createRequire } = await import('node:module'); return createRequire(process.cwd() + '/package.json')('koishi'); });
import '../src/plugins/shared/chatluna-init.js';
import { createRequire } from 'node:module';
import { RunnableLambda } from '@langchain/core/runnables';
import { describe, expect, it, vi } from 'vitest';
import { ReplyFinalizerRequestRegistry, ReplyFinalizerTool } from '../src/plugins/reply/finalizer/tool.js';
import { ChatReplyV1Parser } from '../src/plugins/reply/pipeline/chat-reply-v1.js';
const require = createRequire(process.cwd() + '/package.json');
const { AgentRunner } = require('koishi-plugin-chatluna/llm-core/agent');

describe('ChatLuna native agent execution', () => {
  it('executes the QQ delivery tool through the native runner and returns its final response', async () => {
    const registry = new ReplyFinalizerRequestRegistry();
    registry.begin('request', { canVoice: false, canMeme: false, explicitVoiceRequested: false, explicitMemeRequested: false, hasImageAssetRef: () => false });
    let rounds = 0;
    const runner = new AgentRunner({
      agent: RunnableLambda.from(async () => {
        rounds++;
        return [{ tool: 'qqbot_submit_reply', toolInput: { result: {
          decision: 'reply', messages: [{ type: 'message', content: '原生执行器的回复' }], voice_message: null, meme_message: null,
        } }, toolCallId: 'call-1', log: '' }];
      }),
      tools: [new ReplyFinalizerTool(registry)], maxIterations: 3,
    });
    const result = await runner.invoke({ input: '你好' }, { configurable: {
      session: { platform: 'onebot' }, agentContext: { kind: 'main', requestId: 'request', conversationId: 'conversation' },
    } });
    expect(rounds).toBe(1);
    expect(String(result.output)).toContain('原生执行器的回复');
    expect(String(result.output)).toMatch(/^CHAT_REPLY_V1/);
  });
});
