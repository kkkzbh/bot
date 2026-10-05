import { describe, expect, it } from 'vitest';
import { VersionedJsonCache } from '../../../src/plugins/shared/versioned-json-cache.js';
import { createDatabase } from '../../support/database-stub.js';

describe('versioned historical cache', () => {
  it('returns only same-version historical data and records its fetch time', async () => {
    const database = createDatabase();
    let now = 10_000;
    const cache = new VersionedJsonCache(database as never, 'sync', 'items', 1_000_000, () => now);
    await cache.query('owner', 1, 'hours', 'current', async () => ({ hours: 8 }), () => true);
    now += 500;
    const historical = await cache.query('owner', 1, 'hours', 'current', async () => { throw new TypeError('network down'); }, () => true);
    expect(historical).toEqual(expect.objectContaining({ data: { hours: 8 }, source: 'database', fetchedAt: 10_000 }));
    await expect(cache.query('owner', 2, 'hours', 'current', async () => { throw new TypeError('network down'); }, () => true)).rejects.toThrow('network down');
  });
});
