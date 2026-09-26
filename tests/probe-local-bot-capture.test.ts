import './probe-local-bot-fixture.js';
import { describe, expect, it } from 'vitest';
import { OWNED_GROUP_ID, OWNED_USER_ID, shared, visibleOutput } from './probe-local-bot-fixture.js';

describe('probe-local-bot shared helpers', () => {
  it('hard-fails every current terminal reply implementation token', () => {
    const currentTokens = [
      'qqbot_submit_reply',
      'CHAT_REPLY_V1',
      'AgentTerminalContractError',
      'terminal contract',
      'terminalTool',
      'qqbot_final_response_contract',
      'lc_direct_tool_output',
      'qqbot-internal',
    ];
    for (const token of currentTokens) {
      expect(visibleOutput.INTERNAL_METADATA_TOKENS).toContain(token);
      expect(visibleOutput.findInternalMetadataLeak(`正常开头 ${token} 正常结尾`)).toBe(token);
      expect(visibleOutput.findInternalMetadataLeak(token.toLowerCase())).toBe(token);
    }
    expect(visibleOutput.findInternalMetadataLeak('我搜一下，马上回来。')).toBeNull();
  });

  it('recognizes only the controlled temporary identity namespaces', () => {
    expect(shared.isOwnedTemporaryProbeGroupId(OWNED_GROUP_ID)).toBe(true);
    expect(shared.isOwnedTemporaryProbeUserId(OWNED_USER_ID)).toBe(true);
    expect(shared.isOwnedTemporaryProbeGroupId(shared.LIVE_ACCEPTANCE_GROUP_ID)).toBe(false);
    expect(shared.isOwnedTemporaryProbeUserId('9177543201')).toBe(false);
  });

  it('attributes sessionless owned-channel sends to the active turn without claiming other channels', () => {
    const activeTurn = { messageId: 101 };
    const exactTurn = { messageId: 102 };
    const captures = new Map([[102, exactTurn]]);
    const base = {
      fakeChannelId: OWNED_GROUP_ID,
      fakeUserId: OWNED_USER_ID,
      activeTurnCapture: activeTurn,
      turnCapturesByMessageId: captures,
    };

    expect(shared.resolveOwnedProbeTurnCapture({
      ...base,
      channelId: OWNED_GROUP_ID,
      options: undefined,
    })).toBe(activeTurn);
    expect(shared.resolveOwnedProbeTurnCapture({
      ...base,
      channelId: OWNED_GROUP_ID,
      options: {
        session: {
          channelId: OWNED_GROUP_ID,
          userId: OWNED_USER_ID,
          messageId: 102,
        },
      },
    })).toBe(exactTurn);
    expect(shared.resolveOwnedProbeTurnCapture({
      ...base,
      channelId: '123456789',
      options: undefined,
    })).toBeNull();
    expect(shared.resolveOwnedProbeTurnCapture({
      ...base,
      channelId: OWNED_GROUP_ID,
      options: {
        session: {
          channelId: OWNED_GROUP_ID,
          userId: '890000999999999',
          messageId: 102,
        },
      },
    })).toBeNull();
  });

  it('waits for ready plus successful final delivery instead of stopping at progress', () => {
    const progress = [{ at: 100, ordinal: 1, delivered: true, receipt: ['progress'], payload: '我查一下。' }];
    expect(shared.evaluateTurnTerminal([], progress, [])).toEqual({
      terminal: false,
      status: null,
      at: null,
    });

    const orchestrations = [{
      at: 200,
      ordinal: 2,
      result: { status: 'ready', actions: [{ kind: 'message', parts: [{ kind: 'text', content: '找到了' }] }] },
    }];
    expect(shared.evaluateTurnTerminal(orchestrations, progress, [])).toEqual({
      terminal: false,
      status: 'awaiting_delivery',
      at: 200,
    });
    expect(shared.evaluateTurnTerminal(orchestrations, [
      ...progress,
      { at: 300, ordinal: 3, delivered: true, receipt: ['final'], payload: '找到了' },
    ], [{
      at: 400,
      ordinal: 4,
      plannedUnitCount: 1,
      committedUnitCount: 1,
      completed: true,
    }])).toEqual({ terminal: true, status: 'delivered', at: 200 });
  });

  it('keeps an owned turn active until every final action is delivered', () => {
    const orchestrations = [{
      at: 200,
      ordinal: 2,
      result: {
        status: 'ready',
        actions: [
          { kind: 'message', parts: [{ kind: 'text', content: '结论' }] },
          { kind: 'message', parts: [{ kind: 'text', content: '来源' }] },
        ],
      },
    }];
    const firstDelivery = {
      at: 300,
      ordinal: 3,
      delivered: true,
      receipt: ['first'],
      payload: '结论',
    };
    expect(shared.evaluateTurnTerminal(orchestrations, [firstDelivery], [])).toEqual({
      terminal: false,
      status: 'awaiting_delivery',
      at: 200,
    });
    expect(shared.evaluateTurnTerminal(orchestrations, [
      firstDelivery,
      {
        at: 400,
        ordinal: 4,
        delivered: true,
        receipt: ['second'],
        payload: '来源',
      },
    ], [{
      at: 500,
      ordinal: 5,
      plannedUnitCount: 2,
      committedUnitCount: 2,
      completed: true,
    }])).toEqual({ terminal: true, status: 'delivered', at: 200 });
  });

  it('accepts no-reply and error terminals that do not create a delivery run', () => {
    const noReply = [{
      at: 100,
      ordinal: 1,
      result: { status: 'no_reply', actions: [{ kind: 'no_reply' }] },
    }];
    expect(shared.evaluateTurnTerminal(noReply, [], [])).toEqual({
      terminal: true,
      status: 'no_reply',
      at: 100,
    });

    const error = [{ at: 100, ordinal: 1, result: { status: 'error' } }];
    expect(shared.evaluateTurnTerminal(error, [], [])).toEqual({
      terminal: true,
      status: 'error',
      at: 100,
    });
  });

  it('fails a completed runtime transaction that did not commit every planned unit', () => {
    const ready = [{
      at: 100,
      ordinal: 1,
      result: { status: 'ready', actions: [{ kind: 'message', parts: [{ kind: 'text', content: '回复' }] }] },
    }];
    expect(shared.evaluateTurnTerminal(ready, [], [{
      at: 200,
      ordinal: 2,
      plannedUnitCount: 1,
      committedUnitCount: 0,
      completed: false,
    }])).toEqual({ terminal: true, status: 'incomplete_delivery', at: 100 });
  });

  it('counts media only when typed action and successful matching receipt agree', () => {
    const imageCapture = [{
      at: 200,
      ordinal: 2,
      delivered: true,
      receipt: ['sent'],
      payload: { type: 'image', attrs: { src: 'data:image/png;base64,a' } },
    }];
    const toolImage = [{ at: 100, ordinal: 1, result: { status: 'ready', actions: [{ kind: 'image', assetRef: 'tool:1' }] } }];
    expect(shared.classifyDeliveredTypedMedia(toolImage, imageCapture)).toEqual({
      voice: false,
      sticker: false,
      image: true,
      ambiguous: false,
    });

    const sticker = [{ at: 100, ordinal: 1, result: { status: 'ready', actions: [{ kind: 'sticker', intent: '开心' }] } }];
    expect(shared.classifyDeliveredTypedMedia(sticker, imageCapture)).toEqual({
      voice: false,
      sticker: true,
      image: false,
      ambiguous: false,
    });
    expect(shared.classifyDeliveredTypedMedia(sticker, [{
      ...imageCapture[0],
      delivered: false,
      receipt: null,
    }])).toEqual({ voice: false, sticker: false, image: false, ambiguous: false });

    const deceptiveTextCapture = [{
      at: 200,
      ordinal: 2,
      delivered: true,
      receipt: ['sent'],
      payload: {
        type: 'text',
        attrs: { content: '<image src="https://example.com/not-an-element.png" />' },
        children: [],
      },
    }];
    expect(shared.classifyDeliveredTypedMedia(sticker, deceptiveTextCapture)).toEqual({
      voice: false,
      sticker: false,
      image: false,
      ambiguous: false,
    });

    const mixed = [{
      at: 100,
      ordinal: 1,
      result: {
        status: 'ready',
        actions: [{ kind: 'sticker', intent: '开心' }, { kind: 'image', assetRef: 'tool:1' }],
      },
    }];
    expect(shared.classifyDeliveredTypedMedia(mixed, imageCapture)).toEqual({
      voice: false,
      sticker: false,
      image: false,
      ambiguous: true,
    });

    expect(shared.evaluateVisualDeliveryExpectation('discouraged', {
      voice: false,
      sticker: false,
      image: true,
      ambiguous: false,
    })).toEqual({ ok: false, reason: 'visual_discouraged' });
    expect(shared.evaluateVisualDeliveryExpectation('required', {
      voice: false,
      sticker: false,
      image: true,
      ambiguous: false,
    })).toEqual({ ok: false, reason: 'sticker_required' });
    expect(shared.evaluateVisualDeliveryExpectation('required', {
      voice: false,
      sticker: true,
      image: false,
      ambiguous: false,
    })).toEqual({ ok: true, reason: null });
  });

  it('renders normal text as visible text instead of element json', () => {
    const visible = shared.normalizeVisibleContent({
      type: 'text',
      attrs: { content: 'hello' },
      data: { content: 'hello' },
      children: [],
    });

    expect(visible).toBe('hello');
  });

  it('renders mentions and media placeholders for visible output', () => {
    const visible = shared.normalizeVisibleContent([
      { type: 'at', attrs: { id: '123456' }, children: [] },
      { type: 'text', attrs: { content: ' hi' }, children: [] },
      { type: 'image', attrs: { url: 'https://example.com/a.png' }, children: [] },
      { type: 'voice', attrs: {}, children: [] },
    ]);

    expect(visible).toBe('@123456 hi（图片）（语音）');
  });

  it('serializes payloads into plain json-safe values', () => {
    const payload = shared.serializePayload({
      type: 'text',
      attrs: { content: 'hello' },
      fn: () => 'ignored',
      children: [],
    }) as { type: string; attrs: { content: string }; fn?: unknown };

    expect(payload).toEqual({
      type: 'text',
      attrs: { content: 'hello' },
      children: [],
    });
    expect(payload.fn).toBeUndefined();
  });
});
