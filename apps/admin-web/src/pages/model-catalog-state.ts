import type { ModelCatalogResponse } from '../../../../src/admin/contracts/index.js';

export interface CatalogEntry {
  source: string;
  status: 'idle' | 'loading' | 'ready' | 'error';
  catalog?: ModelCatalogResponse;
  error?: string;
}

export class ModelCatalogState {
  private readonly requests = new Map<string, { controller: AbortController; promise: Promise<ModelCatalogResponse | null> }>();

  constructor(
    readonly entries: Record<string, CatalogEntry>,
    private readonly fetchCatalog: (id: string, signal: AbortSignal) => Promise<ModelCatalogResponse>,
    private readonly describeError: (error: unknown) => string,
    private readonly timeoutMs = 30_000,
  ) {}

  reconcile(sources: Record<string, string>): void {
    for (const id of Object.keys(this.entries)) {
      if (this.entries[id].source !== sources[id]) this.remove(id);
    }
    for (const [id, source] of Object.entries(sources)) {
      if (!this.entries[id]) this.entries[id] = { source, status: 'idle' };
    }
  }

  remove(id: string): void {
    this.requests.get(id)?.controller.abort();
    this.requests.delete(id);
    delete this.entries[id];
  }

  invalidate(id: string): void {
    const source = this.entries[id]?.source;
    this.remove(id);
    if (source !== undefined) this.entries[id] = { source, status: 'idle' };
  }

  load(id: string, force = false): Promise<ModelCatalogResponse | null> {
    const pending = this.requests.get(id);
    if (pending) return pending.promise;
    const entry = this.entries[id];
    if (!entry) return Promise.resolve(null);
    if (!force && entry.status !== 'idle') return Promise.resolve(entry.catalog ?? null);
    const controller = new AbortController();
    entry.status = 'loading';
    delete entry.error;
    const timer = setTimeout(() => {
      controller.abort(new Error('模型目录读取超时，请稍后重试。'));
    }, this.timeoutMs);
    const cancelled = new Promise<never>((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
    });
    const promise = Promise.race([
      Promise.resolve().then(() => this.fetchCatalog(id, controller.signal)),
      cancelled,
    ])
      .then((catalog) => {
        if (this.entries[id] !== entry) return null;
        entry.catalog = catalog;
        entry.status = 'ready';
        return catalog;
      })
      .catch((error: unknown) => {
        if (this.entries[id] !== entry) return null;
        entry.error = this.describeError(error);
        entry.status = 'error';
        return null;
      })
      .finally(() => {
        clearTimeout(timer);
        if (this.requests.get(id)?.controller === controller) this.requests.delete(id);
      });
    this.requests.set(id, { controller, promise });
    return promise;
  }

  dispose(): void {
    for (const id of Object.keys(this.entries)) this.remove(id);
  }
}
