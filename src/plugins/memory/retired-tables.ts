import type { Context } from 'koishi';
import { TABLES } from './schema.js';

interface SqliteDriverLike {
  _all(sql: string, params?: unknown[]): Array<{ name: string }>;
  _run(sql: string, params?: unknown[]): unknown;
}

/** Tables of Memory Ledger V3, retired in 9916535; nothing reads them. */
const RETIRED_TABLE = /^memory_v3_[a-z_]+$/;

/** Drops leftover retired memory tables through the running SQLite driver; returns their names. */
export function dropRetiredMemoryTables(database: Context['database']): string[] {
  const resolver = (database as unknown as { getDriver?: (table: string) => unknown }).getDriver;
  const driver = resolver?.call(database, TABLES.message) as Partial<SqliteDriverLike> | undefined;
  if (typeof driver?._all !== 'function' || typeof driver._run !== 'function') return [];
  const names = driver._all("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'memory_v3_%'")
    .map((row) => row.name).filter((name) => RETIRED_TABLE.test(name));
  for (const name of names) driver._run(`DROP TABLE IF EXISTS "${name}"`);
  return names;
}
