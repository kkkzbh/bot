import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('koishi', async () => {
  const { createRequire } = await import('node:module');
  return createRequire(`${process.cwd()}/package.json`)('koishi');
});
import { Context, h } from 'koishi';

const provider = vi.hoisted(() => ({
  getUserProfile: vi.fn(), getUserRatingHistory: vi.fn(),
  getUserRecentSubmissions: vi.fn(), listContests: vi.fn(),
}));
const renders = vi.hoisted(() => ({ profile: vi.fn(), rating: vi.fn(), menu: vi.fn() }));
vi.mock('../src/plugins/oj-tools/provider.js', () => ({
  CodeforcesProvider: class { constructor() { return provider; } },
}));
vi.mock('../src/plugins/oj-tools/render.js', () => ({
  renderCodeforcesProfileCard: renders.profile,
  renderCodeforcesRatingChart: renders.rating,
}));
vi.mock('../src/plugins/oj-tools/menu.js', () => ({ renderCodeforcesMenu: renders.menu }));
import { apply } from '../src/plugins/oj-tools/index.js';

function harness() {
  const ctx = new Context();
  Object.defineProperty(ctx, 'puppeteer', { value: {} });
  apply(ctx, { cacheTtlMs: 300000, requestIntervalMs: 2100, ratingChartWidth: 1789, ratingChartHeight: 838 });
  return (input = 'cf') => {
    const [name, ...args] = input.split(/\s+/u);
    const command = ctx.$commander.get(name)!;
    return command.execute(command.parse(args.join(' ')));
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  renders.profile.mockResolvedValue({ buffer: Buffer.from('profile'), alt: '资料卡' });
  renders.rating.mockResolvedValue({ buffer: Buffer.from('rating'), alt: '曲线' });
  renders.menu.mockResolvedValue(h.image(Buffer.from('menu'), 'image/png'));
});

describe('Codeforces commands', () => {
  it('returns an image menu for cf and directly queries handles', async () => {
    const run = harness();
    expect(await run()).toEqual([h.image(Buffer.from('menu'), 'image/png')]);
    provider.getUserProfile.mockResolvedValue({ handle: 'tourist' });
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
