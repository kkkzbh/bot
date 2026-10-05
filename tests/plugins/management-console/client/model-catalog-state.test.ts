import { afterEach, describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';
import { ModelCatalogState, type CatalogEntry } from '../../../../src/plugins/management-console/client/src/pages/model-catalog-state.js';
import type { ModelCatalogResponse } from '../../../../src/admin/contracts/index.js';

const catalog = (connectionId: string): ModelCatalogResponse => ({ connectionId, fetchedAt: new Date().toISOString(), models: [] });
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function setup(fetcher: (id: string, signal: AbortSignal) => Promise<ModelCatalogResponse>) {
  const entries = reactive<Record<string, CatalogEntry>>({});
  const state = new ModelCatalogState(entries, fetcher, (error) => (error as Error).message, 100);
  state.reconcile({ codex: 'account-a', copilot: 'account-b' });
  return { state, entries };
}

afterEach(() => vi.useRealTimers());
describe('model catalog loading', () => {
  it('coalesces one connection while allowing another to load independently', async () => {
    const first = deferred<ModelCatalogResponse>();
    const fetcher = vi.fn((id: string) => id === 'codex' ? first.promise : Promise.resolve(catalog(id)));
    const { state, entries } = setup(fetcher);
    const pending = state.load('codex');
    expect(state.load('codex', true)).toBe(pending);
    await state.load('copilot');
    expect(entries.copilot.status).toBe('ready');
    expect(entries.codex.status).toBe('loading');
    first.resolve(catalog('codex'));
    await pending;
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('retains the catalog across configuration reloads and failed refreshes', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(catalog('codex')).mockRejectedValueOnce(new Error('HTTP 502'));
    const { state, entries } = setup(fetcher);
    await state.load('codex');
    state.reconcile({ codex: 'account-a', copilot: 'account-b' });
    await state.load('codex');
    expect(fetcher).toHaveBeenCalledTimes(1);
    const refresh = state.load('codex', true);
    expect(entries.codex.catalog?.connectionId).toBe('codex');
    await refresh;
    expect(entries.codex.status).toBe('error');
    expect(entries.codex.error).toBe('HTTP 502');
    expect(entries.codex.catalog?.connectionId).toBe('codex');
    await state.load('codex');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('discards results from an account replaced during a request', async () => {
    const old = deferred<ModelCatalogResponse>();
    const fetcher = vi.fn().mockImplementationOnce(() => old.promise).mockResolvedValueOnce(catalog('codex'));
    const { state, entries } = setup(fetcher);
    const pending = state.load('codex');
    await Promise.resolve();
    state.reconcile({ codex: 'account-new' });
    await state.load('codex');
    const current = entries.codex.catalog;
    old.resolve({ ...catalog('codex'), fetchedAt: '2000-01-01T00:00:00.000Z' });
    await pending;
    expect(entries.codex.catalog).toBe(current);
  });

  it('ends a stalled request and permits an explicit retry', async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn().mockImplementationOnce(() => new Promise(() => {})).mockResolvedValueOnce(catalog('codex'));
    const { state, entries } = setup(fetcher);
    const pending = state.load('codex');
    await vi.advanceTimersByTimeAsync(100);
    await pending;
    expect(entries.codex.status).toBe('error');
    expect(entries.codex.error).toContain('超时');
    expect(fetcher.mock.calls[0][1].aborted).toBe(true);
    await state.load('codex', true);
    expect(entries.codex.status).toBe('ready');
  });
});
