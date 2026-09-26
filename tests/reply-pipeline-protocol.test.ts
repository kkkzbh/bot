import './reply-pipeline-fixture.js';
import { describe, expect, it } from 'vitest';
import {
  StructuredReplyCompilerError,
  StructuredReplyCompilerService
} from '../src/plugins/reply/pipeline/compiler.js';
import { ReplyOrchestratorService } from '../src/plugins/reply/pipeline/orchestrator.js';
import { createTurnInput } from './reply-pipeline-fixture.js';

describe('reply pipeline / protocol', () => {
  it('compiles CHAT_REPLY_V1 text protocol when selected by the route', async () => {
    const orchestrator = new ReplyOrchestratorService();

    await expect(
      orchestrator.handle(createTurnInput('回一句'), {} as never, {
        routeHint: 'agent',
        outputProtocol: 'chat_reply_v1',
        responseMessage: {
          content: [
            'CHAT_REPLY_V1 abc12345',
            'DECISION reply',
            'BEGIN message',
            '|收到。',
            'END',
            'DONE abc12345',
          ].join('\n'),
        },
      }),
    ).resolves.toMatchObject({
      status: 'ready',
      reply: {
        decision: 'reply',
        outbound_messages: [{ type: 'message', content: '收到。' }],
      },
      actions: [{ kind: 'message', parts: [{ kind: 'text', content: '收到' }] }],
    });
  });

  it('rejects CHAT_REPLY_V1 media blocks that the turn did not authorize', async () => {
    const orchestrator = new ReplyOrchestratorService();

    await expect(
      orchestrator.handle(createTurnInput('发个表情包'), {} as never, {
        routeHint: 'agent',
        outputProtocol: 'chat_reply_v1',
        capabilitySnapshot: {
          canMultiline: true,
          canVoice: false,
          canSticker: false,
          stickerAvailableCount: 0,
          imageAssetRefs: [],
          source: 'test',
        },
        responseMessage: {
          content: [
            'CHAT_REPLY_V1 abc12345',
            'DECISION reply',
            'BEGIN meme',
            '|开心庆祝',
            'END',
            'DONE abc12345',
          ].join('\n'),
        },
      }),
    ).rejects.toMatchObject({
      name: 'StructuredReplyCompilerError',
      diagnostic: expect.objectContaining({
        failureKind: 'invalid_structured_schema',
      }),
    });
  });

  it('compiles CHAT_REPLY_V1 text protocol with explicit empty payload lines', async () => {
    const orchestrator = new ReplyOrchestratorService();

    await expect(
      orchestrator.handle(createTurnInput('我的性格是怎样的？'), {} as never, {
        routeHint: 'agent',
        outputProtocol: 'chat_reply_v1',
        responseMessage: {
          content: [
            'CHAT_REPLY_V1 a1b2c3d4',
            'DECISION reply',
            'BEGIN message',
            '|你——急性子，嘴快，爱挑刺，但也知道什么时候该收手。',
            '|',
            '|对技术话题有热情，喜欢刨根问底，不会满足于敷衍的答案。',
            '|',
            '|不算坏人。',
            'END',
            'DONE a1b2c3d4',
          ].join('\n'),
        },
      }),
    ).resolves.toMatchObject({
      status: 'ready',
      reply: {
        decision: 'reply',
        outbound_messages: [
          {
            type: 'message',
            content: [
              '你——急性子，嘴快，爱挑刺，但也知道什么时候该收手。',
              '',
              '对技术话题有热情，喜欢刨根问底，不会满足于敷衍的答案。',
              '',
              '不算坏人。',
            ].join('\n'),
          },
        ],
      },
    });
  });

  it('rejects plain-text CHAT_REPLY_V1 misses instead of repairing them into natural-language history', async () => {
    const orchestrator = new ReplyOrchestratorService();
    const plainText = [
      '就是日语里的"你好"。最简单的打招呼。',
      '',
      '她大概是因为我刚说了偶尔会说日语，就用日语打了声招呼。',
    ].join('\n');

    await expect(
      orchestrator.handle(createTurnInput('他说那句话是什么意思啊'), {} as never, {
        routeHint: 'agent',
        outputProtocol: 'chat_reply_v1',
        responseMessage: {
          content: plainText,
        },
      }),
    ).rejects.toMatchObject({
      name: 'StructuredReplyCompilerError',
      diagnostic: expect.objectContaining({
        failureKind: 'invalid_text_protocol',
        outputProtocol: 'chat_reply_v1',
        protocolErrorCode: 'MISSING_HEADER',
      }),
    });
  });

  it('rejects CHAT_REPLY_V1 payload lines without a pipe prefix', () => {
    const compiler = new StructuredReplyCompilerService(
      [
        'CHAT_REPLY_V1 history',
        'DECISION reply',
        'BEGIN message',
        '|篮球……国一？',
        '这问题问得没头没脑的。我对篮球没什么兴趣，也不清楚你指的是哪个所谓"国一"。',
        'END',
        'DONE history',
      ].join('\n'),
      { outputProtocol: 'chat_reply_v1' },
    );

    expect(() => compiler.compile()).toThrow(StructuredReplyCompilerError);
    try {
      compiler.compile();
    } catch (error) {
      expect((error as StructuredReplyCompilerError).diagnostic).toMatchObject({
        failureKind: 'invalid_text_protocol',
        outputProtocol: 'chat_reply_v1',
        protocolErrorCode: 'PAYLOAD_LINE_WITHOUT_PIPE',
      });
    }
  });

  it('does not repair partial CHAT_REPLY_V1 protocol fragments as plain text', () => {
    const compiler = new StructuredReplyCompilerService(
      [
        'hello',
        'CHAT_REPLY_V1 abc12345',
        'DECISION no_reply',
        'DONE abc12345',
      ].join('\n'),
      { outputProtocol: 'chat_reply_v1' },
    );

    try {
      compiler.compile();
    } catch (error) {
      expect(error).toBeInstanceOf(StructuredReplyCompilerError);
      expect((error as StructuredReplyCompilerError).diagnostic).toMatchObject({
        failureKind: 'invalid_text_protocol',
        outputProtocol: 'chat_reply_v1',
        protocolErrorCode: 'MISSING_HEADER',
      });
    }
  });
});
