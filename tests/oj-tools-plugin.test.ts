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
const renders = vi.hoisted(() => ({ profile: vi.fn(), rating: vi.fn() }));
vi.mock('../src/plugins/oj-tools/provider.js', () => ({
  CodeforcesProvider: class { constructor() { return provider; } },
}));
vi.mock('../src/plugins/oj-tools/render.js', () => ({
  renderCodeforcesProfileCard: renders.profile,
  renderCodeforcesRatingChart: renders.rating,
}));
import { apply } from '../src/plugins/oj-tools/index.js';

function harness() {
  const actions = new Map<string, (...args: any[]) => any>();
  const ctx = {
    logger: () => ({ warn: vi.fn() }),
    command: (declaration: string) => ({
      action: (handler: (...args: any[]) => any) => actions.set(declaration.split(' ')[0], handler),
    }),
  };
  apply(ctx as never, { cacheTtlMs: 300000, requestIntervalMs: 2100, ratingChartWidth: 1789, ratingChartHeight: 838 });
  return async (command: string, ...args: unknown[]) => {
    const handler = actions.get(command);
    if (!handler) throw Error(`Missing command: ${command}`);
    return handler({}, ...args);
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  renders.profile.mockResolvedValue({ buffer: Buffer.from('profile'), alt: '资料卡' });
  renders.rating.mockResolvedValue({ buffer: Buffer.from('rating'), alt: '曲线' });
});

describe('Codeforces commands', () => {
  it('lists all four commands and returns the profile image and rating summary directly', async () => {
    const run = harness();
    const help = await run('cf');
    for (const command of ['cf.profile', 'cf.rating', 'cf.submissions', 'cf.contests']) expect(help).toContain(command);
    provider.getUserProfile.mockResolvedValue({ handle: 'tourist', rating: 3800, rank: 'legendary grandmaster', maxRating: 4000, solvedTotal: 100 });
    const result = await run('cf.profile', ' tourist ');
    expect(provider.getUserProfile).toHaveBeenCalledWith('tourist');
    expect(result[0]).toEqual(h.image(Buffer.from('profile'), 'image/png'));
    expect(result[1].toString()).toContain('3800');
    expect(result[1].toString()).toContain('100 题');
  });

  it('renders rating history at the configured dimensions, including unrated users', async () => {
    const run = harness();
    const history = { handle: 'newuser', currentRating: null, maxRating: null, points: [] };
    provider.getUserRatingHistory.mockResolvedValue(history);
    const result = await run('cf.rating', 'newuser');
    expect(renders.rating).toHaveBeenCalledWith(history, { width: 1789, height: 838 });
    expect(result[0]).toEqual(h.image(Buffer.from('rating'), 'image/png'));
    expect(result[1].toString()).toContain('Unrated');
    expect(result[1].toString()).toContain('0 场');
  });

  it('returns submission verdicts and handles empty histories', async () => {
    const run = harness();
    provider.getUserRecentSubmissions.mockResolvedValue([{ contestId: 123, problemIndex: 'A', problemName: 'Example', verdict: 'OK', language: 'C++20', submittedAt: 1700000000 }]);
    expect(String(await run('cf.submissions', 'tourist'))).toContain('123A Example · OK · C++20');
    expect(provider.getUserRecentSubmissions).toHaveBeenCalledWith('tourist', 10);
    provider.getUserRecentSubmissions.mockResolvedValue([]);
    expect(String(await run('cf.submissions', 'tourist', 20))).toContain('暂无提交记录');
  });

  it.each(['upcoming', 'running', 'recent_finished'])('queries %s contests and returns their schedule and links', async mode => {
    const run = harness();
    provider.listContests.mockResolvedValue([{ id: 2000, name: 'Round 2000', startTimeSeconds: 1700000000, durationSeconds: 7200 }]);
    const result = String(await run('cf.contests', mode, 5));
    expect(provider.listContests).toHaveBeenCalledWith(mode, 5);
    expect(result).toContain('北京时间');
    expect(result).toContain('120 分钟');
    expect(result).toContain('https://codeforces.com/contest/2000');
  });

  it('defaults to upcoming contests and reports an empty list', async () => {
    const run = harness();
    provider.listContests.mockResolvedValue([]);
    expect(String(await run('cf.contests'))).toContain('暂无符合条件的比赛');
    expect(provider.listContests).toHaveBeenCalledWith('upcoming', 10);
  });

  it('rejects missing handles, unknown modes, and invalid limits before querying', async () => {
    const run = harness();
    for (const command of ['cf.profile', 'cf.rating', 'cf.submissions']) expect(await run(command)).toContain('用法');
    expect(await run('cf.contests', 'unknown')).toContain('比赛状态');
    for (const limit of [0, -1, 21, 1.5, NaN]) {
      expect(await run('cf.submissions', 'tourist', limit)).toContain('1–20');
      expect(await run('cf.contests', 'upcoming', limit)).toContain('1–20');
    }
    for (const method of Object.values(provider)) expect(method).not.toHaveBeenCalled();
  });

  it('parses command arguments through Koishi and dispatches to the provider', async () => {
    const ctx = new Context();
    apply(ctx, { cacheTtlMs: 300000, requestIntervalMs: 2100, ratingChartWidth: 1789, ratingChartHeight: 838 });
    provider.getUserRecentSubmissions.mockResolvedValue([]);
    const command = ctx.$commander.get('cf.submissions');
    expect(command).toBeDefined();
    const argv = command!.parse('tourist 3');
    expect(argv.args).toEqual(['tourist', 3]);
    expect(String(await command!.execute(argv))).toContain('暂无提交记录');
    expect(provider.getUserRecentSubmissions).toHaveBeenCalledWith('tourist', 3);
    await ctx.stop();
  });

  it('preserves the failed operation and provider cause', async () => {
    const run = harness();
    provider.getUserProfile.mockRejectedValue(Error('Codeforces 请求失败（HTTP 503）。'));
    expect(String(await run('cf.profile', 'tourist'))).toContain('用户资料查询失败：Codeforces 请求失败（HTTP 503）');
  });
});
