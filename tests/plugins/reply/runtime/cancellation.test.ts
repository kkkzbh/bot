import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReplyRuntime } from '../../../../src/plugins/reply/runtime/index.js';
import { createArgs } from './fixtures.js';

describe('reply runtime cancellation', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('cancels an active computing run through its request-scoped signal', async () => {
    const drainOutbound = vi.fn(async () => undefined);
    const runtime = new ReplyRuntime({ drainOutbound });

    await runtime.prepareRun({
      ...createArgs({ conversationId: 'conversation-that-must-not-be-used' }),
      mode: 'interrupt',
    });
    const requestSignal = runtime.getRequestSignal('run-1');

    const cancellation = runtime.cancelRun('run-1');
    expect(requestSignal?.aborted).toBe(true);
    expect(runtime.finishRun('run-1')).toMatchObject({ id: 'run-1' });
    await expect(cancellation).resolves.toBe(true);
    expect(drainOutbound).toHaveBeenCalledWith('queue:group-1');
    expect(runtime.getRun('run-1')).toBeNull();
    expect(runtime.isCurrentRun('run-1')).toBe(false);
  });

  it('cancels a computed run through the same request-scoped signal', async () => {
    const drainOutbound = vi.fn(async () => undefined);
    const runtime = new ReplyRuntime({ drainOutbound });

    await runtime.prepareRun({ ...createArgs(), mode: 'interrupt' });
    const requestSignal = runtime.getRequestSignal('run-1');
    expect(runtime.completeCompute('run-1')).toBe(true);

    const cancellation = runtime.cancelRun('run-1');
    expect(requestSignal?.aborted).toBe(true);
    expect(runtime.finishRun('run-1')).toMatchObject({ id: 'run-1' });
    await expect(cancellation).resolves.toBe(true);
    expect(drainOutbound).toHaveBeenCalledTimes(1);
    expect(runtime.getRun('run-1')).toBeNull();
  });

  it('aborts sending and keeps the queue blocked until outbound work drains', async () => {
    let releaseDrain: () => void = () => {};
    const drainOutbound = vi.fn(() => new Promise<void>((resolve) => {
      releaseDrain = resolve;
    }));
    const runtime = new ReplyRuntime({ drainOutbound });

    await runtime.prepareRun({ ...createArgs(), mode: 'interrupt' });
    const requestSignal = runtime.getRequestSignal('run-1');
    expect(runtime.completeCompute('run-1')).toBe(true);
    const sendSignal = runtime.beginSending('run-1');
    expect(sendSignal).not.toBeNull();

    const cancellation = runtime.cancelRun('run-1');
    let queuedResolved = false;
    const queuedPromise = runtime.prepareRun({
      ...createArgs({ runId: 'run-2', input: { text: '第二条' } }),
      mode: 'queue',
    }).then((result) => {
      queuedResolved = true;
      return result;
    });

    expect(sendSignal?.aborted).toBe(true);
    expect(requestSignal?.aborted).toBe(true);
    expect(runtime.finishRun('run-1')).toMatchObject({ id: 'run-1' });
    await Promise.resolve();
    expect(queuedResolved).toBe(false);

    releaseDrain();
    await expect(cancellation).resolves.toBe(true);
    await expect(queuedPromise).resolves.toMatchObject({
      action: 'continue',
      run: expect.objectContaining({ id: 'run-2' }),
    });
  });

  it('cancels a pending interrupt turn before it can become a run', async () => {
    const runtime = new ReplyRuntime({
      drainOutbound: vi.fn(async () => undefined),
      collectWindowMs: 50,
    });

    await runtime.prepareRun({ ...createArgs(), mode: 'interrupt' });
    const pending = runtime.prepareRun({
      ...createArgs({
        runId: 'run-2',
        actorKey: 'queue:group-1:user:u2',
        input: { text: '排队消息', displayName: '乙', userId: 'u2', isDirect: false },
      }),
      mode: 'interrupt',
    });

    await expect(runtime.cancelRun('run-2')).resolves.toBe(true);
    await expect(pending).resolves.toEqual({ action: 'stop' });
    runtime.finishRun('run-1');
    await vi.runAllTimersAsync();
    expect(runtime.getRun('run-2')).toBeNull();
    await expect(runtime.cancelRun('run-2')).resolves.toBe(false);
  });

  it('cancels a queue-mode waiter immediately and never starts it later', async () => {
    const runtime = new ReplyRuntime({
      drainOutbound: vi.fn(async () => undefined),
    });

    await runtime.prepareRun({ ...createArgs(), mode: 'queue' });
    const pending = runtime.prepareRun({
      ...createArgs({ runId: 'run-2', input: { text: '第二条' } }),
      mode: 'queue',
    });

    await expect(runtime.cancelRun('run-2')).resolves.toBe(true);
    await expect(pending).resolves.toEqual({ action: 'stop' });
    runtime.finishRun('run-1');
    await Promise.resolve();
    expect(runtime.getRun('run-2')).toBeNull();
  });

  it('coalesces concurrent cancellation calls into one abort and drain operation', async () => {
    let releaseDrain: () => void = () => {};
    const drainOutbound = vi.fn(() => new Promise<void>((resolve) => {
      releaseDrain = resolve;
    }));
    const runtime = new ReplyRuntime({ drainOutbound });

    await runtime.prepareRun({ ...createArgs(), mode: 'interrupt' });
    const requestSignal = runtime.getRequestSignal('run-1');
    const firstCancellation = runtime.cancelRun('run-1');
    const secondCancellation = runtime.cancelRun('run-1');

    expect(requestSignal?.aborted).toBe(true);
    expect(drainOutbound).toHaveBeenCalledTimes(1);
    expect(runtime.finishRun('run-1')).toMatchObject({ id: 'run-1' });
    releaseDrain();
    await expect(Promise.all([firstCancellation, secondCancellation])).resolves.toEqual([true, true]);
    await expect(runtime.cancelRun('run-1')).resolves.toBe(false);
  });
});
