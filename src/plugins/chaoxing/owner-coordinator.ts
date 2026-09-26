import { ChaoxingRuntimeStoppedError } from './runtime-lifetime.js';

export class ChaoxingOwnerCoordinator {
  private readonly tails = new Map<string, Promise<void>>();
  private closed = false;

  async stop(): Promise<void> {
    this.closed = true;
    await Promise.all(this.tails.values());
  }

  async run<T>(ownerKey: string, operation: () => Promise<T>): Promise<T> {
    if (this.closed) throw new ChaoxingRuntimeStoppedError();
    const predecessor = this.tails.get(ownerKey) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    const tail = predecessor.then(() => current);
    this.tails.set(ownerKey, tail);
    await predecessor;
    try {
      if (this.closed) throw new ChaoxingRuntimeStoppedError();
      return await operation();
    } finally {
      release();
      if (this.tails.get(ownerKey) === tail) this.tails.delete(ownerKey);
    }
  }
}
