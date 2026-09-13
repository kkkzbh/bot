import type { Context } from 'koishi';

export interface CodeforcesQuery {
  id: number;
  kind: 'profile' | 'rating' | 'submissions' | 'contests';
  handle: string;
  handleKey: string;
  rating: number | null;
  queriedAt: number;
  payload: { data: unknown };
}

declare module 'koishi' {
  interface Tables { codeforces_query: CodeforcesQuery }
}

export interface RankingEntry { handle: string; rating: number | null; rank: number }
export interface RankingPage { entries: RankingEntry[]; total: number; page: number; pages: number }

export class CodeforcesStore {
  constructor(private readonly database: Context['database']) {}

  async record(kind: CodeforcesQuery['kind'], handle: string, rating: number | null, data: unknown): Promise<void> {
    await this.database.create('codeforces_query', {
      kind, handle, handleKey: handle.toLowerCase(), rating, queriedAt: Date.now(), payload: { data },
    });
  }

  async ranking(page: number): Promise<RankingPage> {
    const records = await this.database.get('codeforces_query', { $or: [{ kind: 'profile' }, { kind: 'rating' }] }, {
      fields: ['id', 'handle', 'handleKey', 'rating'], sort: { id: 'desc' },
    });
    const latest = new Map<string, typeof records[number]>();
    for (const record of records) if (!latest.has(record.handleKey)) latest.set(record.handleKey, record);
    const sorted = [...latest.values()].sort((a, b) =>
      (b.rating ?? -Infinity) - (a.rating ?? -Infinity) || a.handleKey.localeCompare(b.handleKey, 'en'),
    );
    let rank = 0;
    const entries = sorted.map((entry, index) => {
      if (index === 0 || entry.rating !== sorted[index - 1].rating) rank = index + 1;
      return { handle: entry.handle, rating: entry.rating, rank };
    });
    const pages = Math.max(1, Math.ceil(entries.length / 10));
    if (page > pages) throw new Error(`只有 ${pages} 页，试试 rank${pages > 1 ? ` ${pages}` : ''}。`);
    return { entries: entries.slice((page - 1) * 10, page * 10), total: entries.length, page, pages };
  }
}

export function ensureCodeforcesTables(ctx: Context): void {
  ctx.model.extend('codeforces_query', {
    id: 'unsigned', kind: 'string', handle: 'string', handleKey: 'string',
    rating: { type: 'integer', nullable: true }, queriedAt: 'double', payload: 'json',
  }, { autoInc: true, indexes: [['kind', 'id']] });
}
