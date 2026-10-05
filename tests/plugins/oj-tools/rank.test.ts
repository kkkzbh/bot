import { afterEach, expect, it, vi } from 'vitest';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { prepareRankCard, renderCodeforcesRankHtml } from '../../../src/plugins/oj-tools/rank.js';

vi.mock('koishi', async () => {
  const { createRequire } = await import('node:module');
  return createRequire(`${process.cwd()}/package.json`)('koishi');
});

afterEach(() => vi.unstubAllGlobals());

it('embeds decoded avatars and keeps a deterministic initial for accounts without a photo', async () => {
  const source = createCanvas(120, 60);
  const ctx = source.getContext('2d');
  ctx.fillStyle = '#ff0000';
  ctx.fillRect(0, 0, 120, 60);
  const fetch = vi.fn().mockResolvedValue(new Response(new Uint8Array(source.toBuffer('image/png'))));
  vi.stubGlobal('fetch', fetch);
  const card = await prepareRankCard({ entries: [
    { handle: 'Alice', rank: 1, rating: 2000 }, { handle: 'Bob', rank: 2, rating: null },
  ], total: 2, page: 1, pages: 1 }, new Map([['alice', { avatarUrl: 'https://cdn-userpic.codeforces.com/alice.png', lastSubmittedAt: 0 }], ['bob', { avatarUrl: null, lastSubmittedAt: null }]]));
  expect(fetch).toHaveBeenCalledTimes(1);
  const image = await loadImage(card.entries[0].avatarDataUrl!);
  expect([image.width, image.height]).toEqual([96, 96]);
  expect(card.entries[1].avatarDataUrl).toBeNull();
  const html = renderCodeforcesRankHtml(card);
  expect(html).toContain('src="data:image/png;base64,');
  expect(html).not.toContain('https://cdn-userpic');
  expect(html).toContain('1970-01-01');
  expect(html).toContain('08:00');
  expect(html).toContain('暂无提交');
});

it('shows medal colors by shared rank, escapes handles and omits medals for unrated users', () => {
  const html = renderCodeforcesRankHtml({ entries: [
    { handle: '<b>A</b>', rank: 1, rating: 2000, avatarDataUrl: null, lastSubmittedAt: null },
    { handle: 'B', rank: 2, rating: 1500, avatarDataUrl: null, lastSubmittedAt: null },
    { handle: 'C', rank: 2, rating: 1500, avatarDataUrl: null, lastSubmittedAt: null },
    { handle: 'D', rank: 3, rating: 1400, avatarDataUrl: null, lastSubmittedAt: null },
    { handle: 'E', rank: 3, rating: null, avatarDataUrl: null, lastSubmittedAt: null },
  ], total: 5, page: 1, pages: 1 });
  expect(html.match(/aria-label="金牌"/g)).toHaveLength(1);
  expect(html.match(/aria-label="银牌"/g)).toHaveLength(2);
  expect(html.match(/aria-label="铜牌"/g)).toHaveLength(1);
  expect(html).toContain('&lt;b&gt;A&lt;/b&gt;');
  expect(html).not.toContain('<b>A</b>');
});

it('reports avatar download failures before producing a card', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 503 })));
  await expect(prepareRankCard({ entries: [{ handle: 'A', rank: 1, rating: 1000 }], total: 1, page: 1, pages: 1 },
    new Map([['a', { avatarUrl: 'https://cdn-userpic.codeforces.com/a.png', lastSubmittedAt: null }]]))).rejects.toThrow('HTTP 503');
});
