import './reply-pipeline-fixture.js';
import { describe, expect, it } from 'vitest';
import { ReplyOrchestratorService } from '../src/plugins/reply/pipeline/orchestrator.js';
import { createGroupSession, createGroupTurnInput, createTurnInput, providerResponse } from './reply-pipeline-fixture.js';

describe('reply pipeline / mentions', () => {
  it('resolves inline group member mentions by card, nickname, and user id', async () => {
    const orchestrator = new ReplyOrchestratorService();
    const ready = await orchestrator.handle(createGroupTurnInput('提醒一下对方'), createGroupSession(), {
      routeHint: 'agent',
      capabilitySnapshot: {
        canMultiline: true,
        canMention: true,
        canVoice: false,
        canSticker: false,
        stickerAvailableCount: 0,
        imageAssetRefs: [],
        source: 'test',
      },
      responseMessage: providerResponse({
        decision: 'reply',
        messages: [{
          type: 'message',
          content: '@刘若希 22:00了。麻烦 @希娃儿 看一下；@3623807220 也同步。',
        }]
      }),
    });

    expect(ready.status).toBe('ready');
    if (ready.status !== 'ready') {
      throw new Error('expected ready');
    }
    expect(ready.reply).toEqual({
      decision: 'reply',
      outbound_messages: [
        {
          type: 'message',
          content: '@刘若希 22:00了。麻烦 @希娃儿 看一下；@3623807220 也同步。',
        },
      ],
    });
    expect(ready.actions).toEqual([
      {
        kind: 'message',
        parts: [
          { kind: 'at', userId: '3623807220', label: '刘若希' },
          { kind: 'text', content: ' 22:00了 麻烦 ' },
          { kind: 'at', userId: '3623807220', label: '希娃儿' },
          { kind: 'text', content: ' 看一下；' },
          { kind: 'at', userId: '3623807220', label: '3623807220' },
          { kind: 'text', content: ' 也同步' },
        ],
      },
    ]);
  });

  it('preserves inline mention position in the middle of text', async () => {
    const orchestrator = new ReplyOrchestratorService();
    const ready = await orchestrator.handle(createGroupTurnInput('提醒一下对方'), createGroupSession([
      { user_id: 123456, card: '小祥', nickname: '小祥' },
    ]), {
      routeHint: 'agent',
      capabilitySnapshot: {
        canMultiline: true,
        canMention: true,
        canVoice: false,
        canSticker: false,
        stickerAvailableCount: 0,
        imageAssetRefs: [],
        source: 'test',
      },
      responseMessage: providerResponse({
        decision: 'reply',
        messages: [{
          type: 'message',
          content: '麻烦 @小祥 看一下',
        }]
      }),
    });

    expect(ready.status).toBe('ready');
    if (ready.status !== 'ready') {
      throw new Error('expected ready');
    }
    expect(ready.reply).toEqual({
      decision: 'reply',
      outbound_messages: [
        {
          type: 'message',
          content: '麻烦 @小祥 看一下',
        },
      ],
    });
    expect(ready.actions).toEqual([
      {
        kind: 'message',
        parts: [
          { kind: 'text', content: '麻烦 ' },
          { kind: 'at', userId: '123456', label: '小祥' },
          { kind: 'text', content: ' 看一下' },
        ],
      },
    ]);
  });

  it('resolves adjacent inline mentions separated by a single space', async () => {
    const orchestrator = new ReplyOrchestratorService();
    const ready = await orchestrator.handle(createGroupTurnInput('提醒两个人'), createGroupSession([
      { user_id: 123456, card: '小祥', nickname: '小祥' },
      { user_id: 456789, card: '小月', nickname: '小月' },
    ]), {
      routeHint: 'agent',
      capabilitySnapshot: {
        canMultiline: true,
        canMention: true,
        canVoice: false,
        canSticker: false,
        stickerAvailableCount: 0,
        imageAssetRefs: [],
        source: 'test',
      },
      responseMessage: providerResponse({
        decision: 'reply',
        messages: [{ type: 'message', content: '@小祥 @小月 看一下' }]
      }),
    });

    expect(ready.status).toBe('ready');
    if (ready.status !== 'ready') {
      throw new Error('expected ready');
    }
    expect(ready.actions).toEqual([
      {
        kind: 'message',
        parts: [
          { kind: 'at', userId: '123456', label: '小祥' },
          { kind: 'text', content: ' ' },
          { kind: 'at', userId: '456789', label: '小月' },
          { kind: 'text', content: ' 看一下' },
        ],
      },
    ]);
  });

  it('keeps unmatched, ambiguous, private, and no-space at text as plain text', async () => {
    const orchestrator = new ReplyOrchestratorService();
    const context = {
      routeHint: 'agent' as const,
      capabilitySnapshot: {
        canMultiline: true,
        canMention: true,
        canVoice: false,
        canSticker: false,
        stickerAvailableCount: 0,
        imageAssetRefs: [],
        source: 'test',
      },
      responseMessage: providerResponse({
        decision: 'reply',
        messages: [{ type: 'message', content: '@小祥 看一下' }]
      }),
    };

    await expect(
      orchestrator.handle(createGroupTurnInput('提醒一下对方'), createGroupSession([]), context),
    ).resolves.toMatchObject({
      status: 'ready',
      actions: [
        {
          kind: 'message',
          parts: [
            { kind: 'text', content: '@小祥' },
            { kind: 'text', content: ' 看一下' },
          ],
        },
      ],
    });

    await expect(
      orchestrator.handle(createGroupTurnInput('提醒一下对方'), createGroupSession([
        { user_id: 123456, card: '小祥', nickname: 'a' },
        { user_id: 456789, card: '小祥', nickname: 'b' },
      ]), context),
    ).resolves.toMatchObject({
      status: 'ready',
      actions: [
        {
          kind: 'message',
          parts: [
            { kind: 'text', content: '@小祥' },
            { kind: 'text', content: ' 看一下' },
          ],
        },
      ],
    });

    await expect(
      orchestrator.handle(createTurnInput('提醒一下对方'), createGroupSession(), context),
    ).resolves.toMatchObject({
      status: 'ready',
      actions: [
        {
          kind: 'message',
          parts: [{ kind: 'text', content: '@小祥 看一下' }],
        },
      ],
    });

    await expect(
      orchestrator.handle(createGroupTurnInput('提醒一下对方'), createGroupSession([
        { user_id: 123456, card: '小祥', nickname: '小祥' },
      ]), {
        ...context,
        responseMessage: providerResponse({
          decision: 'reply',
          messages: [{ type: 'message', content: '@小祥看一下' }]
        }),
      }),
    ).resolves.toMatchObject({
      status: 'ready',
      actions: [
        {
          kind: 'message',
          parts: [{ kind: 'text', content: '@小祥看一下' }],
        },
      ],
    });
  });
});
