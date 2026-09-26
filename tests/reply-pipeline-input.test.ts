import './reply-pipeline-fixture.js';
import { describe, expect, it } from 'vitest';
import { buildReplyTurnContext, buildReplyTurnInput, normalizeReplyRouteHint } from '../src/plugins/reply/pipeline/context-builder.js';
import { ReplyOrchestratorService } from '../src/plugins/reply/pipeline/orchestrator.js';
import { normalizeReplyChatMode } from '../src/plugins/shared/reply-chat-mode.js';
import { createTurnInput } from './reply-pipeline-fixture.js';

describe('reply pipeline / input', () => {
  it('maps plugin rooms to the agent route hint without keeping legacy aliases', () => {
    expect(normalizeReplyChatMode('plugin')).toBe('agent');
    expect(normalizeReplyChatMode('reply-agent')).toBeNull();
    expect(normalizeReplyRouteHint('agent')).toBe('agent');
    expect(normalizeReplyRouteHint('plugin')).toBeNull();
    expect(normalizeReplyRouteHint('')).toBeNull();
  });

  it('prefers no_reply for empty input even when an agent hint exists', () => {
    const { route } = buildReplyTurnContext(createTurnInput('   '), {
      routeHint: 'agent',
    });
    expect(route).toBe('no_reply');
  });

  it('keeps image metadata in turn input and routes image-only turns to agent', () => {
    const turnInput = buildReplyTurnInput(
      {
        content: '',
        stripped: { content: '' },
        userId: 'u1',
        isDirect: true,
        messageId: 'msg-1',
      } as never,
      { conversationId: 'conv-1' },
      {
        content: [
          { type: 'text', text: '' },
          { type: 'image_url', image_url: { url: 'https://example.com/1.png' } },
        ],
      },
    );

    expect(turnInput).toMatchObject({
      text: '',
      hasImageInput: true,
      imageCount: 1,
    });

    const { route } = buildReplyTurnContext(turnInput, {
      routeHint: 'agent',
    });
    expect(route).toBe('agent');
  });

  it('strips raw image tags from turn input text while preserving image metadata', () => {
    const turnInput = buildReplyTurnInput(
      {
        content: '<img src="https://example.com/1.png"/> 这是什么',
        stripped: { content: '<img src="https://example.com/1.png"/> 这是什么' },
        userId: 'u1',
        isDirect: true,
      } as never,
      { conversationId: 'conv-1' },
      {
        content: [
          { type: 'text', text: '<img src="https://example.com/1.png"/> 这是什么' },
          { type: 'image_url', image_url: { url: 'https://example.com/1.png' } },
        ],
      },
    );

    expect(turnInput).toMatchObject({
      text: '这是什么',
      hasImageInput: true,
      imageCount: 1,
    });
  });

  it('keeps per-message voice markers when interrupted inputs are aggregated', () => {
    const aggregated = '先打一句字\n（语音）后面补的语音';
    const turnInput = buildReplyTurnInput(
      { content: aggregated, userId: 'u1', isDirect: true } as never,
      { conversationId: 'conv-1' },
      {
        content: aggregated,
        additional_kwargs: {
          qqbot_input_content_meta: { hasImageInput: false, imageCount: 0, hasVoiceInput: true },
        },
      },
    );

    expect(turnInput.text).toBe(aggregated);
  });

  it('uses aggregated transient input metadata after an interrupted voice turn', () => {
    const turnInput = buildReplyTurnInput(
      {
        content: '语音转写内容\n还有一句',
        stripped: { content: '还有一句' },
        userId: 'u1',
        isDirect: true,
      } as never,
      { conversationId: 'conv-1' },
      {
        content: '语音转写内容\n还有一句',
        additional_kwargs: {
          qqbot_input_content_meta: {
            hasImageInput: false,
            imageCount: 0,
            hasVoiceInput: true,
          },
        },
      },
    );

    expect(turnInput).toMatchObject({
      text: '（语音）语音转写内容\n还有一句',
      hasVoiceInput: true,
      hasImageInput: false,
      imageCount: 0,
    });
  });

  it('normalizes incoming mention tags into readable text on the text route', () => {
    const turnInput = buildReplyTurnInput(
      {
        content: '<at id="3889019833" name="揽探长"/>弟弟回来的时候已经死了吗？',
        stripped: { content: '' },
        userId: 'u1',
        isDirect: true,
      } as never,
      { conversationId: 'conv-1' },
      {
        content: '<at id="3889019833" name="揽探长"/>弟弟回来的时候已经死了吗？',
      },
    );

    expect(turnInput).toMatchObject({
      text: '@揽探长 弟弟回来的时候已经死了吗？',
      hasImageInput: false,
      imageCount: 0,
    });
  });

  it('returns await_model before the structured reply is available', async () => {
    const orchestrator = new ReplyOrchestratorService();
    const result = await orchestrator.handle(createTurnInput('查一下液态玻璃'), {} as never, {
      routeHint: 'agent',
    });

    expect(result.status).toBe('await_model');
    if (result.status !== 'await_model') {
      throw new Error('expected await_model');
    }
    expect(result.route).toBe('agent');
  });
});
