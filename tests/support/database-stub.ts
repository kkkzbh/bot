import { vi } from 'vitest';

export function createDatabase() {
  const tables = new Map<string, Record<string, any>[]>();
  const ids = new Map<string, number>();
  const rows = (table: string) => tables.get(table) ?? [];
  const matches = (row: Record<string, any>, query: Record<string, any>) => Object.entries(query).every(([key, value]) => row[key] === value);
  return {
    tables,
    get: vi.fn(async (table: string, query: Record<string, any>) => rows(table).filter((row) => matches(row, query))),
    create: vi.fn(async (table: string, input: Record<string, any>) => {
      const id = (ids.get(table) ?? 0) + 1;
      ids.set(table, id);
      const row = { id, ...input };
      tables.set(table, [...rows(table), row]);
      return row;
    }),
    set: vi.fn(async (table: string, query: Record<string, any>, patch: Record<string, any>) => {
      tables.set(table, rows(table).map((row) => matches(row, query) ? { ...row, ...patch } : row));
    }),
    remove: vi.fn(async (table: string, query: Record<string, any>) => {
      tables.set(table, rows(table).filter((row) => !matches(row, query)));
    }),
  };
}
