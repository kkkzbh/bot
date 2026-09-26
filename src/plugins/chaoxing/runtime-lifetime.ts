const lifetimes = new WeakMap<object, Promise<void>>();

export class ChaoxingRuntimeStoppedError extends Error {
  constructor() {
    super('学习通插件正在重载，请稍后重试。');
    this.name = 'ChaoxingRuntimeStoppedError';
  }
}

/** Cordis does not await dispose hooks; queue recovery must await this handover. */
export class ChaoxingRuntimeLifetime {
  private readonly controller = new AbortController();
  private readonly predecessor: Promise<void>;
  private readonly active = new Set<Promise<unknown>>();
  private readonly cleanups: Array<() => Promise<void>> = [];
  private readonly release: () => void;
  private stopping?: Promise<void>;

  constructor(root: object) {
    this.predecessor = lifetimes.get(root) ?? Promise.resolve();
    let release!: () => void;
    const closed = new Promise<void>(resolve => { release = resolve; });
    this.release = () => {
      release();
      if (lifetimes.get(root) === closed) lifetimes.delete(root);
    };
    lifetimes.set(root, closed);
  }

  get signal(): AbortSignal { return this.controller.signal; }

  async activate(): Promise<boolean> {
    await this.predecessor;
    return !this.signal.aborted;
  }

  onStop(cleanup: () => Promise<void>): void {
    this.signal.throwIfAborted();
    this.cleanups.push(cleanup);
  }

  async run<T>(operation: () => Promise<T>): Promise<T> {
    this.signal.throwIfAborted();
    const task = Promise.resolve().then(() => {
      this.signal.throwIfAborted();
      return operation();
    });
    this.active.add(task);
    try { return await task; } finally { this.active.delete(task); }
  }

  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.controller.abort(new ChaoxingRuntimeStoppedError());
    this.stopping = (async () => {
      const results = await Promise.allSettled([
        this.predecessor, ...this.active,
        ...this.cleanups.map(cleanup => Promise.resolve().then(cleanup)),
      ]);
      this.release();
      const failures = results.filter((result): result is PromiseRejectedResult =>
        result.status === 'rejected' && !(result.reason instanceof ChaoxingRuntimeStoppedError));
      if (failures.length) throw new AggregateError(failures.map(result => result.reason), '学习通插件停止失败。');
    })();
    return this.stopping;
  }
}
