import { Logger } from 'koishi';
import type { AdminLogEntry } from '../../admin/contracts/index.js';

const DEFAULT_CAPACITY = 1_000;
type AdminLogListener = (entry: AdminLogEntry) => void;
import { configuredSecretValues, redactAdminLogContent } from '../../shared/log-redaction.js';
export { redactAdminLogContent } from '../../shared/log-redaction.js';

export class AdminLogService {
  private readonly entries: AdminLogEntry[] = [];
  private readonly target: Logger.Target;
  private readonly secretValues: string[];
  private readonly listeners = new Set<AdminLogListener>();
  private disposed = false;

  constructor(private readonly capacity = DEFAULT_CAPACITY, env: NodeJS.ProcessEnv = process.env) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) throw new Error('Admin log capacity 必须是正整数。');
    this.secretValues = configuredSecretValues(env);
    this.target = {
      levels: { base: Logger.DEBUG, sqlite: Logger.INFO },
      record: (record) => this.capture(record),
    };
    Logger.targets.push(this.target);
  }

  private capture(record: Logger.Record): void {
    const entry: AdminLogEntry = {
      id: record.id,
      cursor: `logger-${record.id}`,
      timestamp: record.timestamp,
      level: record.type,
      namespace: record.name,
      content: redactAdminLogContent(record.content, this.secretValues),
    };
    this.entries.push(entry);
    if (this.entries.length > this.capacity) this.entries.splice(0, this.entries.length - this.capacity);
    for (const listener of this.listeners) {
      try {
        listener({ ...entry });
      } catch {
        // Logger targets must remain synchronous and must never fail the original log call.
      }
    }
  }

  subscribe(listener: AdminLogListener): () => void {
    if (this.disposed) throw new Error('Admin log service 已关闭。');
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  read(after: number, limit: number): { entries: AdminLogEntry[]; nextCursor: number; truncated: boolean } {
    if (!Number.isSafeInteger(after) || after < 0) throw new Error('Admin log cursor 无效。');
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw new Error('Admin log limit 无效。');

    const oldestId = this.entries[0]?.id ?? 0;
    const latestId = this.entries.at(-1)?.id ?? 0;
    const truncated = after > 0 && oldestId > after + 1;
    const entries = after === 0
      ? this.entries.slice(-limit)
      : this.entries.filter((entry) => entry.id > after).slice(0, limit);
    return {
      entries: entries.map((entry) => ({ ...entry })),
      nextCursor: entries.at(-1)?.id ?? Math.max(after, latestId),
      truncated,
    };
  }

  redact(content: string): string {
    return redactAdminLogContent(content, this.secretValues);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.listeners.clear();
    const index = Logger.targets.indexOf(this.target);
    if (index >= 0) Logger.targets.splice(index, 1);
  }
}
