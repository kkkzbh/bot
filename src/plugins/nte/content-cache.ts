import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

const SNAPSHOT_SCHEMA_VERSION = 1;
const SNAPSHOT_KEY_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

export interface NteSnapshot<T> {
  key: string;
  sources: string[];
  fetchedAt: number;
  data: T;
}

export interface NteSnapshotInfo {
  key: string;
  sources: string[];
  fetchedAt: number;
}

export type NteSnapshotStage = 'cache-read' | 'cache-write';

export class NteSnapshotError extends Error {
  readonly stage: NteSnapshotStage;
  readonly key: string;
  readonly diagnostic: string;

  constructor(message: string, options: { stage: NteSnapshotStage; key: string; diagnostic: string; cause?: unknown }) {
    super(message);
    this.name = 'NteSnapshotError';
    this.stage = options.stage;
    this.key = options.key;
    this.diagnostic = options.diagnostic;
    if (options.cause !== undefined) this.cause = options.cause;
  }
}

/** Raised when a refresh fails; carries the last durable snapshot time without exposing its data as current. */
export class NteRefreshError extends Error {
  readonly key: string;
  readonly snapshotFetchedAt: number | null;

  constructor(key: string, cause: unknown, snapshotFetchedAt: number | null) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'NteRefreshError';
    this.key = key;
    this.snapshotFetchedAt = snapshotFetchedAt;
    this.cause = cause;
  }
}

export interface NteSnapshotStoreOptions {
  dir: string;
  ttlMs: number;
  now: () => number;
}

interface Refreshed<T> {
  data: T;
  sources: string[];
}

/**
 * Durable, atomically written content snapshots. A snapshot is served only while it is
 * younger than the TTL; once stale, callers get either a successful refresh or the refresh
 * error. Concurrent requests for the same key share one refresh.
 */
export class NteSnapshotStore {
  private readonly memory = new Map<string, NteSnapshot<unknown>>();
  private readonly pending = new Map<string, Promise<NteSnapshot<unknown>>>();

  constructor(private readonly options: NteSnapshotStoreOptions) {
    if (!Number.isFinite(options.ttlMs) || options.ttlMs <= 0) throw new Error(`invalid snapshot ttlMs ${options.ttlMs}`);
  }

  async get<T>(key: string, schema: z.ZodType<T>, refresh: () => Promise<Refreshed<T>>): Promise<NteSnapshot<T>> {
    assertKey(key);
    const cached = this.memory.get(key) as NteSnapshot<T> | undefined;
    if (cached && this.isFresh(cached)) return cached;
    const inflight = this.pending.get(key) as Promise<NteSnapshot<T>> | undefined;
    if (inflight) return inflight;

    const task = this.load(key, schema, refresh);
    this.pending.set(key, task);
    try {
      return await task;
    } finally {
      if (this.pending.get(key) === task) this.pending.delete(key);
    }
  }

  /** Returns metadata of the stored snapshot (fresh or stale) without refreshing. */
  async info(key: string, schema: z.ZodTypeAny): Promise<NteSnapshotInfo | null> {
    assertKey(key);
    const snapshot = this.memory.get(key) ?? await this.readDisk(key, schema);
    return snapshot ? { key, sources: [...snapshot.sources], fetchedAt: snapshot.fetchedAt } : null;
  }

  /** Drops the memory and disk snapshots so the next read of each key must refresh. */
  async invalidate(keys: string[]): Promise<void> {
    for (const key of keys) {
      assertKey(key);
      this.memory.delete(key);
      try {
        await rm(this.pathOf(key), { force: true });
      } catch (error) {
        throw new NteSnapshotError('清除异环内容缓存失败。', {
          stage: 'cache-write',
          key,
          diagnostic: `remove snapshot failed key=${key}: ${describeError(error)}`,
          cause: error,
        });
      }
    }
  }

  async drain(): Promise<void> {
    await Promise.allSettled([...this.pending.values()]);
  }

  private isFresh(snapshot: NteSnapshot<unknown>): boolean {
    const age = this.options.now() - snapshot.fetchedAt;
    return age >= 0 && age < this.options.ttlMs;
  }

  private async load<T>(key: string, schema: z.ZodType<T>, refresh: () => Promise<Refreshed<T>>): Promise<NteSnapshot<T>> {
    const stored = await this.readDisk(key, schema);
    if (stored && this.isFresh(stored)) {
      this.memory.set(key, stored);
      return stored;
    }

    let refreshed: Refreshed<T>;
    try {
      refreshed = await refresh();
    } catch (error) {
      throw new NteRefreshError(key, error, stored?.fetchedAt ?? null);
    }
    const snapshot: NteSnapshot<T> = {
      key,
      sources: [...refreshed.sources],
      fetchedAt: this.options.now(),
      data: refreshed.data,
    };
    await this.writeDisk(snapshot);
    this.memory.set(key, snapshot);
    return snapshot;
  }

  private pathOf(key: string): string {
    return join(this.options.dir, `${key}.json`);
  }

  private async readDisk<T>(key: string, schema: z.ZodType<T>): Promise<NteSnapshot<T> | null> {
    const path = this.pathOf(key);
    let raw: string;
    try {
      raw = await readFile(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw new NteSnapshotError('读取异环内容快照失败，请联系管理员检查运行目录。', {
        stage: 'cache-read',
        key,
        diagnostic: `snapshot read failed key=${key}: ${describeError(error)}`,
        cause: error,
      });
    }
    const envelope = z.object({
      schemaVersion: z.literal(SNAPSHOT_SCHEMA_VERSION),
      key: z.literal(key),
      sources: z.array(z.string().url()).min(1),
      fetchedAt: z.number().int().nonnegative(),
      data: schema,
    });
    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch (error) {
      throw new NteSnapshotError('异环内容快照损坏，请清除该内容缓存后重试。', {
        stage: 'cache-read', key, diagnostic: `invalid JSON in ${key}`, cause: error,
      });
    }
    const parsed = envelope.safeParse(payload);
    if (!parsed.success) throw new NteSnapshotError('异环内容快照格式不正确，请清除该内容缓存后重试。', {
      stage: 'cache-read', key, diagnostic: `snapshot ${key}: ${parsed.error.message}`,
    });
    return { key, sources: parsed.data.sources, fetchedAt: parsed.data.fetchedAt, data: parsed.data.data as T };
  }

  private async writeDisk<T>(snapshot: NteSnapshot<T>): Promise<void> {
    const path = this.pathOf(snapshot.key);
    const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await mkdir(this.options.dir, { recursive: true });
      await writeFile(temporary, `${JSON.stringify({ schemaVersion: SNAPSHOT_SCHEMA_VERSION, ...snapshot })}\n`, 'utf8');
      await rename(temporary, path);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      throw new NteSnapshotError('保存异环内容快照失败，请联系管理员检查运行目录。', {
        stage: 'cache-write',
        key: snapshot.key,
        diagnostic: `snapshot write failed key=${snapshot.key}: ${describeError(error)}`,
        cause: error,
      });
    }
  }
}

function assertKey(key: string): void {
  if (!SNAPSHOT_KEY_PATTERN.test(key)) throw new Error(`invalid snapshot key ${JSON.stringify(key)}`);
}

function describeError(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`.slice(0, 300);
  return String(error).slice(0, 300);
}
