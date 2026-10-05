import './fixtures.js';
import { describe, expect, it, vi } from 'vitest';
import {
  HbuJwAcademicCache,
  hbuJwDatabaseFallbackPolicy,
} from '../../../src/plugins/hbu-jw/academic-cache.js';
import { HbuJwStore } from '../../../src/plugins/hbu-jw/store.js';
import type {
  DatabaseLike
} from '../../../src/plugins/hbu-jw/types.js';
import { cookieJar, createDatabase, examPlanEvent, identity, scoreRow } from './fixtures.js';

describe('hbu-jw academic cache', () => {
  const auth = {
    cookieJar: cookieJar(),
    credentialVersion: 1,
  };

  it('falls back to a fresh empty database snapshot', async () => {
    const database = createDatabase();
    const store = new HbuJwStore(database as unknown as DatabaseLike);
    const seedClient = {
      getExamSchedule: vi.fn(async () => []),
    };
    const seedCache = new HbuJwAcademicCache(store, seedClient as never, () => Date.UTC(2026, 6, 1));

    const seeded = await seedCache.getExamSchedule(identity(), auth, hbuJwDatabaseFallbackPolicy());

    expect(seeded).toMatchObject({ source: 'remote', data: [] });
    expect(database.tables.get('hbu_jw_academic_sync_state')?.[0]).toMatchObject({
      dataKind: 'exam_event',
      scopeKey: 'current',
      rowCount: 0,
    });

    const failingClient = {
      getExamSchedule: vi.fn(async () => {
        throw new Error('jw unavailable');
      }),
    };
    const fallbackCache = new HbuJwAcademicCache(store, failingClient as never, () => Date.UTC(2026, 6, 2));

    const fallback = await fallbackCache.getExamSchedule(identity(), auth, hbuJwDatabaseFallbackPolicy());

    expect(fallback).toMatchObject({ source: 'database', data: [] });
    expect(failingClient.getExamSchedule).toHaveBeenCalledWith(auth.cookieJar);
  });

  it('rejects stale database snapshots', async () => {
    const database = createDatabase();
    const store = new HbuJwStore(database as unknown as DatabaseLike);
    const seedCache = new HbuJwAcademicCache(
      store,
      { getExamSchedule: vi.fn(async () => [examPlanEvent()]) } as never,
      () => Date.UTC(2026, 6, 1),
    );
    await seedCache.getExamSchedule(identity(), auth, hbuJwDatabaseFallbackPolicy());
    const staleCache = new HbuJwAcademicCache(
      store,
      {
        getExamSchedule: vi.fn(async () => {
          throw new Error('jw unavailable');
        }),
      } as never,
      () => Date.UTC(2027, 0, 15),
    );

    await expect(staleCache.getExamSchedule(identity(), auth, hbuJwDatabaseFallbackPolicy())).rejects.toThrow('jw unavailable');
  });

  it('updates changed rows and deletes rows missing from the latest remote snapshot', async () => {
    const database = createDatabase();
    const store = new HbuJwStore(database as unknown as DatabaseLike);
    const firstClient = {
      getAllPassingScores: vi.fn(async () => [
        scoreRow({ id: { executiveEducationPlanNumber: '2025-2026-2-2', courseNumber: 'CACHE001' }, courseName: '缓存软件工程', gradePointScore: 4 }),
        scoreRow({ id: { executiveEducationPlanNumber: '2025-2026-2-2', courseNumber: 'CACHE002' }, courseName: '待删除课程', gradePointScore: 3 }),
      ]),
    };
    const firstCache = new HbuJwAcademicCache(store, firstClient as never, () => Date.UTC(2026, 6, 1));
    await firstCache.getAllPassingScores(identity(), auth, hbuJwDatabaseFallbackPolicy());
    const firstRows = database.tables.get('hbu_jw_academic_item') ?? [];
    const stableRecordKey = firstRows.find((row) => String(row.rawJson).includes('缓存软件工程'))?.recordKey;

    const secondClient = {
      getAllPassingScores: vi.fn(async () => [
        scoreRow({ id: { executiveEducationPlanNumber: '2025-2026-2-2', courseNumber: 'CACHE001' }, courseName: '缓存软件工程', gradePointScore: 4.5 }),
      ]),
    };
    const secondCache = new HbuJwAcademicCache(store, secondClient as never, () => Date.UTC(2026, 6, 2));
    await secondCache.getAllPassingScores(identity(), auth, hbuJwDatabaseFallbackPolicy());

    const rows = database.tables.get('hbu_jw_academic_item') ?? [];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ recordKey: stableRecordKey, fetchedAt: Date.UTC(2026, 6, 2) });
    expect(JSON.parse(String(rows[0]?.rawJson))).toMatchObject({
      courseName: '缓存软件工程',
      gradePointScore: 4.5,
    });
    expect(JSON.stringify(rows)).not.toContain('待删除课程');
  });
});
