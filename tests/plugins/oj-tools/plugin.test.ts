import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('koishi', async () => {
  const { createRequire } = await import('node:module');
  return createRequire(`${process.cwd()}/package.json`)('koishi');
});
import { Context, h } from 'koishi';

const provider = vi.hoisted(() => ({
  getRankingDetails: vi.fn(), getUserProfile: vi.fn(), getUserRatingHistory: vi.fn(),
  getUserRecentSubmissions: vi.fn(), listContests: vi.fn(),
}));
const database = { create: vi.fn(), get: vi.fn() };
const renders = vi.hoisted(() => ({ profile: vi.fn(), rating: vi.fn(), menu: vi.fn(), rank: vi.fn() }));
vi.mock('../../../src/plugins/oj-tools/provider.js', () => ({
  CodeforcesProvider: class { constructor() { return provider; } },
}));
vi.mock('../../../src/plugins/oj-tools/render.js', () => ({
  renderCodeforcesProfileCard: renders.profile,
  renderCodeforcesRatingChart: renders.rating,
}));
vi.mock('../../../src/plugins/oj-tools/menu.js', async importOriginal => ({ ...await importOriginal<object>(), renderCodeforcesMenu: renders.menu }));
vi.mock('../../../src/plugins/oj-tools/rank.js', () => ({ renderCodeforcesRank: renders.rank }));
import { commandHandler } from '../../support/koishi-command-fixture.js';
import type { NativeFeatureReplyInput } from '../../../src/types/native-feature-chat.js';
import { apply } from '../../../src/plugins/oj-tools/index.js';

function harness() {
  const ctx = new Context();
  Object.defineProperty(ctx, 'puppeteer', { value: {} });
  Object.defineProperty(ctx, 'database', { value: database });
  Object.defineProperty(ctx, 'model', { value: { extend: vi.fn() } });
  let result: NativeFeatureReplyInput;
  Object.defineProperty(ctx, 'nativeFeatureChat', { value: { registerCapability: () => () => {}, sendReply: async (_session: unknown, input: NativeFeatureReplyInput) => { result = input; } } });
  apply(ctx, { cacheTtlMs: 300000, requestIntervalMs: 2100, ratingChartWidth: 1789, ratingChartHeight: 838 });
  return async (input = 'cf') => {
    await commandHandler(ctx)({ isDirect: true, userId: 'user', content: input });
    return result!.reply;
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  database.get.mockResolvedValue([]);
  provider.getRankingDetails.mockResolvedValue(new Map());
  renders.rank.mockResolvedValue(h.image(Buffer.from('rank'), 'image/png'));
  renders.profile.mockResolvedValue({ buffer: Buffer.from('profile'), alt: '资料卡' });
  renders.rating.mockResolvedValue({ buffer: Buffer.from('rating'), alt: '曲线' });
  renders.menu.mockResolvedValue(h.image(Buffer.from('menu'), 'image/png'));
});

describe('Codeforces commands', () => {
  it('returns an image menu for cf and directly queries handles', async () => {
    const run = harness();
    expect(await run()).toEqual([h.image(Buffer.from('menu'), 'image/png')]);
    provider.getUserProfile.mockResolvedValue({ handle: 'tourist', rating: 3900 });
    expect(await run('cf tourist')).toEqual([h.image(Buffer.from('profile'), 'image/png')]);
    expect(provider.getUserProfile).toHaveBeenCalledWith('tourist');
  });

  it('renders rating history through the rating command', async () => {
    const history = { handle: 'newuser', currentRating: null, maxRating: null, points: [] };
    provider.getUserRatingHistory.mockResolvedValue(history);
    expect(await harness()('rating newuser')).toEqual([h.image(Buffer.from('rating'), 'image/png')]);
    expect(renders.rating).toHaveBeenCalledWith(history, { width: 1789, height: 838 });
  });

  it('returns five recent submissions and handles empty histories', async () => {
    const run = harness();
    provider.getUserRecentSubmissions.mockResolvedValue([{ contestId: 123, problemIndex: 'A', problemName: 'Example', verdict: 'OK' }]);
    expect(String(await run('sub tourist'))).toContain('123A Example · OK');
    expect(provider.getUserRecentSubmissions).toHaveBeenCalledWith('tourist', 5);
    provider.getUserRecentSubmissions.mockResolvedValue([]);
    expect(String(await run('sub tourist'))).toContain('暂无提交记录');
  });

  it.each([['ct', 'upcoming'], ['ct 进行中', 'running'], ['ct 已结束', 'recent_finished']])('queries %s', async (input, mode) => {
    provider.listContests.mockResolvedValue([{ id: 2000, name: 'Round 2000', startTimeSeconds: 1700000000 }]);
    const result = String(await harness()(input));
    expect(provider.listContests).toHaveBeenCalledWith(mode, 5);
    expect(result).toContain('北京时间');
    expect(result).toContain('https://codeforces.com/contest/2000');
  });

  it('gives a short example for incomplete or invalid commands without querying', async () => {
    const run = harness();
    for (const input of ['rating', 'sub', 'sub tourist 10', 'ct 错误', 'cf tourist extra']) {
      expect(String(await run(input))).toMatch(/试试|查资料/);
    }
    for (const method of Object.values(provider)) expect(method).not.toHaveBeenCalled();
  });

  it('preserves the failed operation and provider cause', async () => {
    provider.getUserProfile.mockRejectedValue(Error('Codeforces 请求失败（HTTP 503）。'));
    expect(String(await harness()('cf tourist'))).toContain('用户资料查询失败：Codeforces 请求失败（HTTP 503）');
  });
});

it('stores successful queries including empty results and keeps failures out of history', async () => {
  const run = harness();
  const profile = { handle: 'Alice', rating: 1500 };
  provider.getUserProfile.mockResolvedValue(profile);
  await run('cf Alice');
  expect(database.create).toHaveBeenLastCalledWith('codeforces_query', expect.objectContaining({
    kind: 'profile', handle: 'Alice', handleKey: 'alice', rating: 1500, payload: { data: profile },
  }));
  provider.getUserRecentSubmissions.mockResolvedValue([]);
  await run('sub Alice');
  expect(database.create).toHaveBeenLastCalledWith('codeforces_query', expect.objectContaining({ kind: 'submissions', payload: { data: [] } }));
  provider.getUserProfile.mockRejectedValue(new Error('HTTP 503'));
  await run('cf Alice');
  expect(database.create).toHaveBeenCalledTimes(2);
});

it('renders rank pages with avatar lookup without recording another query', async () => {
  const run = harness();
  expect(await run('rank')).toEqual([h.image(Buffer.from('rank'), 'image/png')]);
  expect(renders.rank).toHaveBeenCalledWith({}, { entries: [], total: 0, page: 1, pages: 1 }, new Map());
  for (const input of ['rank 0', 'rank -1', 'rank 1.5', 'rank foo', 'rank 9007199254740992']) {
    expect(String(await run(input))).toContain('试试：rank');
  }
  expect(String(await run('rank 2'))).toContain('只有 1 页');
  expect(database.create).not.toHaveBeenCalled();
  expect(provider.getRankingDetails).toHaveBeenCalledWith([]);
  expect(provider.getUserProfile).not.toHaveBeenCalled();
});

it('reports storage failures and preserves stored profiles when rendering fails', async () => {
  const run = harness();
  provider.getUserProfile.mockResolvedValue({ handle: 'Alice', rating: 1500 });
  database.create.mockRejectedValueOnce(new Error('SQLITE_FULL'));
  expect(String(await run('cf Alice'))).toContain('SQLITE_FULL');
  expect(renders.profile).not.toHaveBeenCalled();
  renders.profile.mockRejectedValueOnce(new Error('avatar HTTP 503'));
  expect(String(await run('cf Alice'))).toContain('avatar HTTP 503');
  expect(database.create).toHaveBeenCalledTimes(2);
});
