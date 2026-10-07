import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { NteContentService, buildCodes, buildCalendar, extractOfficialCodes } from '../../../src/plugins/nte/content.js';
import type { NteAnnouncement } from '../../../src/plugins/nte/contracts.js';
import { createTemporaryDirectory } from '../../support/temporary-directory.js';

// Public post 495743 from the official API, captured 2026-10-07; unrelated user data removed.
const fixture = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures/official-code-post.json'), 'utf8'));
const NOW = Date.UTC(2026, 9, 7);
const DEADLINE = Date.UTC(2026, 9, 14, 21, 59);
const post: NteAnnouncement = { id: '495743', title: '黑羽特别馈赠', text: JSON.parse(fixture.post.structuredContent).map((item: { txt?: string }) => item.txt ?? '').join(''), images: [], url: 'https://www.tajiduo.com/bbs/index.html#/post?postId=495743&id=2', publishedAt: fixture.post.sendTime };

it('recognizes the official code, preserves its UTC+8 deadline and does not revive expired third-party entries', () => {
  const items = buildCodes([post], [
    { code: 'BLACKBIRDINNTE', rewards: 'wrong', label: '', failed: false, updatedAt: NOW },
    { code: 'STALECODE', rewards: '', label: '2026年9月20日23:59', failed: false, updatedAt: Date.UTC(2026, 8, 10) },
    { code: 'UNKNOWNCODE', rewards: '', label: '', failed: false, updatedAt: NOW },
  ], NOW);
  expect(items.find(item => item.code === 'BLACKBIRDINNTE')).toMatchObject({ status: 'announced', expiresAt: DEADLINE, rewards: '方斯x10000、甲硬币x30000、异构单元x20', sourceUrl: post.url });
  expect(items.find(item => item.code === 'STALECODE')?.status).toBe('expired');
  expect(items.find(item => item.code === 'UNKNOWNCODE')?.status).toBe('unverified');
  expect(buildCodes([post], [], DEADLINE)[0].status).toBe('expired');
});

it('handles year rollover and keeps ambiguous shared code deadlines unverified', () => {
  const newYear = { ...post, publishedAt: Date.UTC(2026, 11, 30), text: '兑换码：NEWYEARCODE\n截止时间：1月5日05:59' };
  expect(buildCodes([newYear], [], Date.UTC(2027, 0, 1))[0]).toMatchObject({ expiresAt: Date.UTC(2027, 0, 4, 21, 59), status: 'announced' });
  const ambiguous = '兑换码：AAAAAA、BBBBBB\n截止时间：10月15日05:59';
  expect(extractOfficialCodes(ambiguous).map(item => item.expiry)).toEqual([null, null]);
  expect(buildCodes([{ ...post, text: '兑换码：DATEONLY\n截止时间：2026年10月15日' }], [], NOW)[0].status).toBe('unverified');
});

it('derives a calendar only from labelled event dates and retains source links', () => {
  const calendar = buildCalendar([{ ...post, text: '截图拍摄于2026年10月1日。\n活动时间：2026年10月8日10:00 至 2026年10月15日05:59' }], NOW);
  expect(calendar).toMatchObject([{ startsAt: Date.UTC(2026, 9, 8, 2), endsAt: DEADLINE, sourceUrl: post.url }]);
  expect(buildCalendar([{ ...post, text: '截图拍摄于2026年10月1日。' }], NOW)).toEqual([]);
});

it('uses official codes independently of the optional feed, coalesces refresh and reports stale snapshot failures', async () => {
  const directory = createTemporaryDirectory('nte-content-');
  let now = NOW;
  let fail = false;
  const fetchImpl = vi.fn(async (url: string | URL | Request) => {
    expect(String(url)).toContain('bbs-api.tajiduo.com');
    return fail ? new Response('unavailable', { status: 503 }) : Response.json({ code: 0, data: { posts: [fixture.post], users: fixture.users, version: fixture.post.sendTime, hasMore: false } });
  }) as unknown as typeof fetch;
  const options = { cacheDir: directory, cacheTtlMs: 60_000, requestIntervalMs: 0, now: () => now, fetchImpl };
  let content = new NteContentService(options);
  try {
    const [announcements, codes] = await Promise.all([content.announcements(), content.codes()]);
    expect(announcements[0]).toMatchObject({ id: '495743', text: post.text.trim() });
    expect(codes[0].code).toBe('BLACKBIRDINNTE');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await content.dispose(); content = new NteContentService(options);
    expect((await content.codes())[0].status).toBe('announced');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    now += 60_001; fail = true;
    await expect(content.codes()).rejects.toMatchObject({ operation: 'codes', stage: 'http', status: 503, snapshotFetchedAt: NOW });
    expect((await content.snapshotInfo('codes'))?.fetchedAt).toBe(NOW);
  } finally { await content.dispose(); }
});

it('rejects a forged official author and a remote JavaScript expression', async () => {
  const content = new NteContentService({ cacheDir: createTemporaryDirectory('nte-author-'), cacheTtlMs: 60_000, requestIntervalMs: 0,
    fetchImpl: async () => Response.json({ code: 0, data: { posts: [{ ...fixture.post, uid: 42 }], users: [{ uid: 42, nickname: '异环', officialMaster: true }], version: fixture.post.sendTime, hasMore: false } }),
  });
  await expect(content.announcements()).rejects.toMatchObject({ stage: 'identity' });
  await content.dispose();
  const feed = new NteContentService({ cacheDir: createTemporaryDirectory('nte-feed-'), cacheTtlMs: 60_000, requestIntervalMs: 0, includeThirdPartyCodes: true,
    fetchImpl: async url => String(url).includes('data_173') ? new Response('var mlList = process.exit();')
      : Response.json({ code: 0, data: { posts: [fixture.post], users: fixture.users, version: fixture.post.sendTime, hasMore: false } }),
  });
  await expect(feed.codes()).rejects.toMatchObject({ stage: 'parse', source: 'code-feed' });
  await feed.dispose();
});
