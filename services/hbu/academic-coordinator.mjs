import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

export class AcademicTransactionError extends Error {
  constructor(code, message, options = {}) {
    super(message);
    this.name = 'AcademicTransactionError';
    this.code = code;
    this.stage = options.stage;
    this.upstreamStatus = options.upstreamStatus;
    this.retryable = options.retryable === true;
    this.detail = options.detail;
  }
}

// One lock owns the shared WebVPN's academic identity across HTTP and browser callers.
export class AcademicCoordinator {
  constructor({ prepare, verify, idleMs = 60000 }) {
    this.prepare = prepare;
    this.verify = verify;
    this.idleMs = idleMs;
    this.tail = Promise.resolve();
    this.context = new AsyncLocalStorage();
    this.active = null;
  }

  exclusive(operation) {
    if (this.context.getStore() === this) return operation();
    const next = this.tail.then(() => this.context.run(this, operation));
    this.tail = next.catch(() => {});
    return next;
  }

  async acquire(studentId, casCookies, signal) {
    let ready, failed;
    const result = new Promise((resolve, reject) => { ready = resolve; failed = reject; });
    void this.exclusive(async () => {
      if (signal?.aborted) throw new AcademicTransactionError('academic_queue_cancelled', '教务排队请求已取消');
      await this.prepare(studentId, casCookies);
      if (signal?.aborted) throw new AcademicTransactionError('academic_queue_cancelled', '教务排队请求已取消');
      let release;
      const done = new Promise(resolve => { release = resolve; });
      const lease = { id: randomUUID(), studentId, release, operations: Promise.resolve(), closing: false, verified: false, timer: null };
      this.active = lease;
      this.arm(lease);
      ready(lease.id);
      await done;
    }).catch(failed);
    return result;
  }

  requireLease(id) {
    const lease = this.active;
    if (!lease || lease.id !== id || lease.closing) {
      throw new AcademicTransactionError('academic_transaction_expired', '教务查询事务已结束或超时，请重新查询');
    }
    return lease;
  }

  arm(lease) {
    clearTimeout(lease.timer);
    lease.timer = setTimeout(() => { void this.finish(lease.id, false).catch(() => {}); }, this.idleMs);
    lease.timer.unref?.();
  }

  execute(id, operation) {
    const lease = this.requireLease(id);
    clearTimeout(lease.timer);
    const next = lease.operations.then(() => this.context.run(this, async () => {
      lease.verified = false;
      const value = await operation();
      await this.verify(lease.studentId);
      lease.verified = true;
      return value;
    }));
    lease.operations = next.catch(() => {});
    void next.finally(() => { if (!lease.closing) this.arm(lease); }).catch(() => {});
    return next;
  }

  async finish(id, verify = true) {
    const lease = this.requireLease(id);
    lease.closing = true;
    clearTimeout(lease.timer);
    try {
      await lease.operations;
      if (verify && !lease.verified) await this.context.run(this, () => this.verify(lease.studentId));
    } finally {
      this.active = null;
      lease.release();
    }
  }
}
