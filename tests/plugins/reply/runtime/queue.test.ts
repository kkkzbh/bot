import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReplyRuntime } from '../../../../src/plugins/reply/runtime/index.js';
import { createArgs } from './fixtures.js';

describe('reply runtime queue', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('queues the next run until the previous run finishes in queue mode', async () => {
    const runtime = new ReplyRuntime({
      drainOutbound: vi.fn(async () => undefined),
    });

    const first = await runtime.prepareRun({
      ...createArgs(),
      mode: 'queue',
    });
    expect(first.action).toBe('continue');
    const firstRequestSignal = runtime.getRequestSignal('run-1');

    let resolved = false;
    const nextRunPromise = runtime.prepareRun({
      ...createArgs({
        runId: 'run-2',
        input: { text: '第二条', hasImageInput: false, imageCount: 0, displayName: '用户', userId: 'u1', isDirect: true },
      }),
      mode: 'queue',
    }).then((result) => {
      resolved = true;
      return result;
    });

    await Promise.resolve();
    expect(resolved).toBe(false);

    runtime.finishRun('run-1');
    const nextRun = await nextRunPromise;

    expect(firstRequestSignal?.aborted).toBe(false);
    expect(nextRun.action).toBe('continue');
    expect(nextRun.run?.id).toBe('run-2');
    expect(runtime.isCurrentRun('run-2')).toBe(true);
  });

  it('queues a different group speaker instead of interrupting the current run', async () => {
    const runtime = new ReplyRuntime({
      drainOutbound: vi.fn(async () => undefined),
      collectWindowMs: 50,
    });

    const first = await runtime.prepareRun({
      ...createArgs({
        input: { text: 'A', hasImageInput: false, imageCount: 0, displayName: '甲', userId: 'u1', isDirect: false },
      }),
      mode: 'interrupt',
    });
    expect(first.action).toBe('continue');
    const firstRequestSignal = runtime.getRequestSignal('run-1');

    let secondResolved = false;
    const secondPromise = runtime.prepareRun({
      ...createArgs({
        runId: 'run-2',
        actorKey: 'queue:group-1:user:u2',
        input: { text: 'B', hasImageInput: false, imageCount: 0, displayName: '乙', userId: 'u2', isDirect: false },
      }),
      mode: 'interrupt',
    }).then((result) => {
      secondResolved = true;
      return result;
    });

    await vi.advanceTimersByTimeAsync(60);
    await Promise.resolve();

    expect(firstRequestSignal?.aborted).toBe(false);
    expect(secondResolved).toBe(false);

    runtime.finishRun('run-1');
    await expect(secondPromise).resolves.toMatchObject({
      action: 'continue',
      inputText: 'B',
      continuationContext: undefined,
    });
  });

  it('starts computing the next queued speaker while the previous speaker is sending', async () => {
    const runtime = new ReplyRuntime({
      drainOutbound: vi.fn(async () => undefined),
      collectWindowMs: 50,
    });

    await runtime.prepareRun({
      ...createArgs({
        input: { text: 'A1', hasImageInput: false, imageCount: 0, displayName: '甲', userId: 'u1', isDirect: false },
      }),
      mode: 'interrupt',
    });

    const speakerBPromise = runtime.prepareRun({
      ...createArgs({
        runId: 'run-2',
        actorKey: 'queue:group-1:user:u2',
        input: { text: 'B1', hasImageInput: false, imageCount: 0, displayName: '乙', userId: 'u2', isDirect: false },
      }),
      mode: 'interrupt',
    });

    await vi.advanceTimersByTimeAsync(60);
    expect(runtime.completeCompute('run-1')).toBe(true);

    const sendSignal = runtime.beginSending('run-1');
    expect(sendSignal).not.toBeNull();

    await expect(speakerBPromise).resolves.toMatchObject({
      action: 'continue',
      run: expect.objectContaining({ id: 'run-2' }),
      inputText: 'B1',
    });
  });

  it('merges same-actor queued messages and only lets the latest carrier continue', async () => {
    const runtime = new ReplyRuntime({
      drainOutbound: vi.fn(async () => undefined),
      collectWindowMs: 50,
    });

    await runtime.prepareRun({
      ...createArgs({
        input: { text: 'A1', hasImageInput: false, imageCount: 0, displayName: '甲', userId: 'u1', isDirect: false },
      }),
      mode: 'interrupt',
    });

    const speakerBPromise = runtime.prepareRun({
      ...createArgs({
        runId: 'run-2',
        actorKey: 'queue:group-1:user:u2',
        input: { text: 'B1', hasImageInput: false, imageCount: 0, displayName: '乙', userId: 'u2', isDirect: false },
      }),
      mode: 'interrupt',
    });

    await vi.advanceTimersByTimeAsync(60);

    const earlierSelfPromise = runtime.prepareRun({
      ...createArgs({
        runId: 'run-3',
        input: { text: 'A2', hasImageInput: false, imageCount: 0, displayName: '甲', userId: 'u1', isDirect: false },
      }),
      mode: 'interrupt',
    });

    const latestSelfPromise = runtime.prepareRun({
      ...createArgs({
        runId: 'run-4',
        input: { text: 'A3', hasImageInput: false, imageCount: 0, displayName: '甲', userId: 'u1', isDirect: false },
      }),
      mode: 'interrupt',
    });
    expect(runtime.finishRun('run-1')).toMatchObject({ id: 'run-1' });

    await speakerBPromise;
    await vi.advanceTimersByTimeAsync(60);

    runtime.finishRun('run-2');
    await expect(earlierSelfPromise).resolves.toEqual({ action: 'stop' });
    await expect(latestSelfPromise).resolves.toMatchObject({
      action: 'continue',
      inputText: 'A1\nA2\nA3',
      continuationContext: undefined,
    });
  });

  it('allows forced cleanup to release a blocked queue and stays safe on repeated finishRun calls', async () => {
    const runtime = new ReplyRuntime({
      drainOutbound: vi.fn(async () => undefined),
      collectWindowMs: 50,
    });

    await runtime.prepareRun({
      ...createArgs({
        input: { text: 'A1', hasImageInput: false, imageCount: 0, displayName: '甲', userId: 'u1', isDirect: false },
      }),
      mode: 'interrupt',
    });

    const speakerBPromise = runtime.prepareRun({
      ...createArgs({
        runId: 'run-2',
        actorKey: 'queue:group-1:user:u2',
        input: { text: 'B1', hasImageInput: false, imageCount: 0, displayName: '乙', userId: 'u2', isDirect: false },
      }),
      mode: 'interrupt',
    });

    expect(runtime.finishRun('run-1')).toMatchObject({ id: 'run-1' });
    expect(runtime.finishRun('run-1')).toBeNull();

    await expect(speakerBPromise).resolves.toMatchObject({
      action: 'continue',
      run: expect.objectContaining({ id: 'run-2' }),
      inputText: 'B1',
    });
  });
});
