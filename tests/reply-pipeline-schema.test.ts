import './reply-pipeline-fixture.js';
import { describe, expect, it } from 'vitest';
import {
  StructuredReplyCompilerError,
  StructuredReplyCompilerService,
  StructuredReplyEmptyModelOutputError,
} from '../src/plugins/reply/pipeline/compiler.js';
import { ReplyOrchestratorService } from '../src/plugins/reply/pipeline/orchestrator.js';
import { createTurnInput, providerResponse } from './reply-pipeline-fixture.js';

describe('reply pipeline / schema', () => {
  it('unwraps a native no_reply envelope into the internal StructuredReply', () => {
    const compiler = new StructuredReplyCompilerService(JSON.stringify({
      result: {
        decision: 'no_reply',
        messages: null,
        voice_message: null,
        meme_message: null,
      },
    }));

    expect(compiler.compile()).toEqual({
      decision: 'no_reply',
      outbound_messages: null,
    });
  });

  it('unwraps ordered native text content into internal outbound messages', () => {
    const compiler = new StructuredReplyCompilerService(JSON.stringify({
      result: {
        decision: 'reply',
        messages: [
          { type: 'message', content: '先说结论。' },
          { type: 'structured_block', content: '1. 第一项\n2. 第二项' },
        ],
        voice_message: null,
        meme_message: null,
      },
    }));

    expect(compiler.compile()).toEqual({
      decision: 'reply',
      outbound_messages: [
        { type: 'message', content: '先说结论。' },
        { type: 'structured_block', content: '1. 第一项\n2. 第二项' },
      ],
    });
  });

  it('unwraps native voice and meme singleton fields after ordered content', () => {
    const compiler = new StructuredReplyCompilerService(JSON.stringify({
      result: {
        decision: 'reply',
        messages: [{ type: 'message', content: '文字在前。' }],
        voice_message: { type: 'voice', content: '收到。' },
        meme_message: { type: 'meme', content: '无语地看对方一眼' },
      },
    }));

    expect(compiler.compile()).toEqual({
      decision: 'reply',
      outbound_messages: [
        { type: 'message', content: '文字在前。' },
        { type: 'voice', content: '收到。' },
        { type: 'meme', content: '无语地看对方一眼' },
      ],
    });
  });

  it('rejects a native reply envelope when messages are missing', async () => {
    const orchestrator = new ReplyOrchestratorService();

    await expect(
      orchestrator.handle(createTurnInput('回一句'), {} as never, {
        routeHint: 'agent',
        responseMessage: providerResponse({
          decision: 'reply'
        }),
      }),
    ).rejects.toThrow('invalid provider envelope');
  });

  it('rejects reply outputs with only empty normalized messages', async () => {
    const orchestrator = new ReplyOrchestratorService();

    await expect(
      orchestrator.handle(createTurnInput('回一句'), {} as never, {
        routeHint: 'agent',
        responseMessage: providerResponse({
          decision: 'reply',
          messages: [{ type: 'message', content: '' }]
        }),
      }),
    ).rejects.toThrow('invalid provider envelope');
  });

  it('accepts strict JSON strings and rejects non-JSON text immediately', async () => {
    const orchestrator = new ReplyOrchestratorService();

    await expect(
      orchestrator.handle(createTurnInput('回一句'), {} as never, {
        routeHint: 'agent',
        responseMessage: providerResponse({
          decision: 'reply',
          messages: [{ type: 'message', content: '收到。' }],
          voice_message: null,
          meme_message: null
        }),
      }),
    ).resolves.toMatchObject({
      status: 'ready',
      reply: {
        decision: 'reply',
        outbound_messages: [{ type: 'message', content: '收到。' }],
      },
    });

    await expect(
      orchestrator.handle(createTurnInput('回一句'), {} as never, {
        routeHint: 'agent',
        responseMessage: {
          content: '收到，这就去查。',
        },
      }),
    ).rejects.toMatchObject({
      name: 'StructuredReplyCompilerError',
      diagnostic: expect.objectContaining({
        failureKind: 'invalid_structured_json',
      }),
    });
  });

  it('throws a dedicated error when the model output is empty', () => {
    const compiler = new StructuredReplyCompilerService('   ');

    expect(() => compiler.compile()).toThrow(StructuredReplyEmptyModelOutputError);
    try {
      compiler.compile();
    } catch (error) {
      expect(error).toBeInstanceOf(StructuredReplyEmptyModelOutputError);
      expect((error as StructuredReplyEmptyModelOutputError).diagnostic).toMatchObject({
        failureKind: 'provider_empty_finish',
        rawTextLength: 0,
      });
    }
  });

  it('rejects fenced json and requires the raw model output itself to be JSON', async () => {
    const orchestrator = new ReplyOrchestratorService();

    await expect(
      orchestrator.handle(createTurnInput('回一句'), {} as never, {
        routeHint: 'agent',
        responseMessage: {
          content: ['```json', '{"result":{"decision":"reply","messages":[{"type":"message","content":"收到。"}],"voice_message":null,"meme_message":null}}', '```'].join(
            '\n',
          ),
        },
      }),
    ).rejects.toMatchObject({
      name: 'StructuredReplyCompilerError',
      diagnostic: expect.objectContaining({
        failureKind: 'invalid_structured_json',
      }),
    });
  });

  it('classifies schema-invalid JSON separately from non-JSON text', () => {
    const compiler = new StructuredReplyCompilerService(
      JSON.stringify({
        result: {
          decision: 'reply',
        },
      }),
    );

    try {
      compiler.compile();
    } catch (error) {
      expect(error).toBeInstanceOf(StructuredReplyCompilerError);
      expect((error as StructuredReplyCompilerError).diagnostic).toMatchObject({
        failureKind: 'invalid_structured_schema',
      });
    }
  });

  it('classifies lost provider tool calls when the diagnostic says they vanished before compilation', () => {
    const compiler = new StructuredReplyCompilerService({
      content: '',
      additional_kwargs: {
        __chatluna_provider_response_diagnostic_v1: {
          requestMode: 'chat_completions',
          providerToolCallCount: 1,
          messageToolCallCount: 0,
          toolCallChunkCount: 0,
          functionCallPresent: false,
        },
      },
    });

    try {
      compiler.compile();
    } catch (error) {
      expect(error).toBeInstanceOf(StructuredReplyEmptyModelOutputError);
      expect((error as StructuredReplyEmptyModelOutputError).diagnostic).toMatchObject({
        failureKind: 'provider_tool_calls_lost',
        requestMode: 'chat_completions',
      });
    }
  });

  it('rejects provider fields that are unavailable for the current turn', async () => {
    const orchestrator = new ReplyOrchestratorService();

    await expect(
      orchestrator.handle(createTurnInput('来个语音和表情包'), {} as never, {
        routeHint: 'agent',
        capabilitySnapshot: {
          canMultiline: true,
          canVoice: false,
          canSticker: false,
          stickerAvailableCount: 0,
          imageAssetRefs: [],
          source: 'test',
        },
        responseMessage: providerResponse({
          decision: 'reply',
          messages: [],
          voice_message: { type: 'voice', content: '查到了。' },
          meme_message: { type: 'meme', content: '无语地看对方一眼' }
        }),
      }),
    ).rejects.toThrow('invalid provider envelope');
  });

  it('rejects obsolete message mentions fields', async () => {
    const orchestrator = new ReplyOrchestratorService();

    await expect(
      orchestrator.handle(createTurnInput('列个清单'), {} as never, {
        routeHint: 'agent',
        responseMessage: providerResponse({
          decision: 'reply',
          messages: [{ type: 'message', content: 'hi', mentions: ['u1'] }],
          voice_message: null,
          meme_message: null
        }),
      }),
    ).rejects.toThrow('result.messages.0 Unrecognized key');
  });
});
