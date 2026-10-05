import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import type { Context } from 'koishi';
import type SQLiteDriver from '@koishijs/plugin-database-sqlite';
import { expect, it } from 'vitest';
import { CodeforcesStore, ensureCodeforcesTables } from '../../../src/plugins/oj-tools/store.js';

const require = createRequire(join(process.cwd(), 'package.json'));
const { Context: KoishiContext } = require('koishi') as { Context: new () => Context };
const driver = (require('@koishijs/plugin-database-sqlite') as { default: typeof SQLiteDriver }).default;

it('persists query snapshots across SQLite restarts and ranks latest distinct users with ties and pagination', async () => {
  await mkdir(join(process.cwd(), '.runtime/tmp'), { recursive: true });
  const directory = await mkdtemp(join(process.cwd(), '.runtime/tmp/cf-store-'));
  let ctx = new KoishiContext();
  const start = async () => {
    ctx.plugin(driver, { path: join(directory, 'queries.db') });
    await ctx.start();
    ensureCodeforcesTables(ctx);
    await (ctx.model as unknown as { prepared(): Promise<void> }).prepared();
    return new CodeforcesStore(ctx.database);
  };
  try {
    let store = await start();
    expect(await store.ranking(1)).toEqual({ entries: [], page: 1, pages: 1, total: 0 });
    await store.record('profile', 'Alice', 2000, { rating: 2000 });
    await store.record('rating', 'alice', 1200, { currentRating: 1200 });
    await store.record('profile', 'Bob', 1600, { rating: 1600 });
    await store.record('profile', 'Carol', 1600, { rating: 1600 });
    await store.record('profile', 'Unrated', null, { rating: null });
    await store.record('submissions', 'Bob', null, []);
    await store.record('contests', '', null, { mode: 'upcoming', items: [] });
    await ctx.stop();
    ctx = new KoishiContext();
    store = await start();
    expect((await store.ranking(1)).entries).toEqual([
      { handle: 'Bob', rating: 1600, rank: 1 },
      { handle: 'Carol', rating: 1600, rank: 1 },
      { handle: 'alice', rating: 1200, rank: 3 },
      { handle: 'Unrated', rating: null, rank: 4 },
    ]);
    const history = await ctx.database.get('codeforces_query', {});
    expect(history).toHaveLength(7);
    expect(history[0].payload).toEqual({ data: { rating: 2000 } });
    expect(history[0].queriedAt).toBeGreaterThan(0);
    for (let index = 0; index < 8; index++) await store.record('profile', `user${index}`, 800 + index, {});
    expect((await store.ranking(1)).entries).toHaveLength(10);
    expect(await store.ranking(2)).toMatchObject({ page: 2, pages: 2, total: 12, entries: [
      { handle: 'user0', rating: 800, rank: 11 }, { handle: 'Unrated', rating: null, rank: 12 },
    ] });
    await expect(store.ranking(3)).rejects.toThrow('只有 2 页');
  } finally {
    await ctx.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
