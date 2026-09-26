import './reply-pipeline-fixture.js';
import { describe, expect, it } from 'vitest';
import { ReplyOrchestratorService } from '../src/plugins/reply/pipeline/orchestrator.js';
import { createTurnInput, providerResponse } from './reply-pipeline-fixture.js';

describe('reply pipeline / actions', () => {
  it('resolves structured reply voice and meme actions against capability snapshot', async () => {
    const orchestrator = new ReplyOrchestratorService();
    const turnInput = createTurnInput('用语音说收到，再配个无语表情包');

    const ready = await orchestrator.handle(turnInput, {} as never, {
      routeHint: 'agent',
      capabilitySnapshot: {
        canMultiline: true,
        canVoice: true,
        canSticker: true,
        stickerAvailableCount: 2,
        imageAssetRefs: [],
        source: 'test',
      },
      responseMessage: providerResponse({
        decision: 'reply',
        messages: [],
        voice_message: { type: 'voice', content: '收到。' },
        meme_message: { type: 'meme', content: '无语地看对方一眼' }
      }),
    });

    expect(ready.status).toBe('ready');
    if (ready.status !== 'ready') {
      throw new Error('expected ready');
    }
    expect(ready.reply).toEqual({
      decision: 'reply',
      outbound_messages: [
        { type: 'voice', content: '收到。' },
        { type: 'meme', content: '无语地看对方一眼' },
      ],
    });
    expect(ready.actions).toEqual([
      { kind: 'voice', content: '收到。' },
      { kind: 'sticker', intent: '无语地看对方一眼' },
    ]);
  });

  it('resolves structured block content as a dedicated action', async () => {
    const orchestrator = new ReplyOrchestratorService();
    const ready = await orchestrator.handle(createTurnInput('列个清单'), {} as never, {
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
        messages: [{ type: 'structured_block', content: '* 牛奶\n2) 面包' }]
      }),
    });

    expect(ready.status).toBe('ready');
    if (ready.status !== 'ready') {
      throw new Error('expected ready');
    }
    expect(ready.reply).toEqual({
      decision: 'reply',
      outbound_messages: [
        { type: 'structured_block', content: '- 牛奶\n2. 面包' },
      ],
    });
    expect(ready.actions).toEqual([
      { kind: 'structured_block', content: '- 牛奶\n2. 面包' },
    ]);
  });

  it('resolves image outbound messages into image actions', async () => {
    const orchestrator = new ReplyOrchestratorService();
    const ready = await orchestrator.handle(createTurnInput('给我图'), {} as never, {
      routeHint: 'agent',
      capabilitySnapshot: {
        canMultiline: true,
        canVoice: false,
        canSticker: false,
        stickerAvailableCount: 0,
        imageAssetRefs: ['https://example.com/cf.png'],
        source: 'test',
      },
      responseMessage: providerResponse({
        decision: 'reply',
        messages: [{ type: 'image', assetRef: 'https://example.com/cf.png', alt: 'Codeforces 分数卡' }]
      }),
    });

    expect(ready.status).toBe('ready');
    if (ready.status !== 'ready') {
      throw new Error('expected ready');
    }
    expect(ready.reply).toEqual({
      decision: 'reply',
      outbound_messages: [
        { type: 'image', assetRef: 'https://example.com/cf.png', alt: 'Codeforces 分数卡' },
      ],
    });
    expect(ready.actions).toEqual([
      { kind: 'image', assetRef: 'https://example.com/cf.png', alt: 'Codeforces 分数卡' },
    ]);
  });

  it('rejects image references that were not produced in the current reply run', async () => {
    const orchestrator = new ReplyOrchestratorService();
    await expect(orchestrator.handle(createTurnInput('给我图'), {} as never, {
      routeHint: 'agent',
      capabilitySnapshot: {
        canMultiline: true,
        canVoice: false,
        canSticker: false,
        stickerAvailableCount: 0,
        imageAssetRefs: ['asset:tool:authorized'],
        source: 'test',
      },
      responseMessage: providerResponse({
        decision: 'reply',
        messages: [{ type: 'image', assetRef: 'https://hallucinated.example/image.png', alt: '图片' }]
      }),
    })).rejects.toThrow('not produced by this reply run');
  });

  it('preserves the model-authored order for image and text output', async () => {
    const orchestrator = new ReplyOrchestratorService();
    const ready = await orchestrator.handle(createTurnInput('cf liuliu00'), {} as never, {
      routeHint: 'agent',
      capabilitySnapshot: {
        canMultiline: true,
        canVoice: false,
        canSticker: false,
        stickerAvailableCount: 0,
        imageAssetRefs: ['https://example.com/cf.png'],
        source: 'test',
      },
      responseMessage: providerResponse({
        decision: 'reply',
        messages: [{ type: 'message', content: 'liuliu00 目前 rating 896，段位 newbie。' },
        { type: 'image', assetRef: 'https://example.com/cf.png', alt: 'liuliu00 的 Codeforces 分数卡' }]
      }),
    });

    expect(ready.status).toBe('ready');
    if (ready.status !== 'ready') {
      throw new Error('expected ready');
    }
    expect(ready.reply).toEqual({
      decision: 'reply',
      outbound_messages: [
        { type: 'message', content: 'liuliu00 目前 rating 896，段位 newbie。' },
        { type: 'image', assetRef: 'https://example.com/cf.png', alt: 'liuliu00 的 Codeforces 分数卡' },
      ],
    });
    expect(ready.actions).toEqual([
      { kind: 'message', parts: [{ kind: 'text', content: 'liuliu00 目前 rating 896 段位 newbie' }] },
      { kind: 'image', assetRef: 'https://example.com/cf.png', alt: 'liuliu00 的 Codeforces 分数卡' },
    ]);
  });

  it('sanitizes markdown-like message content and sends each plain text line separately', async () => {
    const orchestrator = new ReplyOrchestratorService();
    const ready = await orchestrator.handle(createTurnInput('回一句'), {} as never, {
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
        messages: [{ type: 'message', content: '# 标题\n- 第一项\n2. 第二项' }]
      }),
    });

    expect(ready.status).toBe('ready');
    if (ready.status !== 'ready') {
      throw new Error('expected ready');
    }
    expect(ready.reply).toEqual({
      decision: 'reply',
      outbound_messages: [
        { type: 'message', content: '标题\n第一项\n第二项' },
      ],
    });
    expect(ready.actions).toEqual([
      { kind: 'message', parts: [{ kind: 'text', content: '标题' }] },
      { kind: 'message', parts: [{ kind: 'text', content: '第一项' }] },
      { kind: 'message', parts: [{ kind: 'text', content: '第二项' }] },
    ]);
  });
});
