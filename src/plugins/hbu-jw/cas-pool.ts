export class HbuJwCasPool {
  private readonly locks = new Map<string, Promise<void>>();

  runExclusive<T>(ownerKey: string, operation: () => Promise<T>): Promise<T> {
    if (!ownerKey || typeof operation !== 'function') {
      throw new TypeError('CAS pool owner key and operation are required');
    }
    const previous = this.locks.get(ownerKey) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.locks.set(ownerKey, current);
    return previous
      .then(operation)
      .finally(() => {
        release();
        if (this.locks.get(ownerKey) === current) this.locks.delete(ownerKey);
      });
  }
}
