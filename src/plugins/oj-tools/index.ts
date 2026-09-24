import { Context, Schema, h } from 'koishi';
import { CodeforcesProvider, type ContestQueryMode } from './provider.js';
import type { FeatureMenuPuppeteerLike } from '../shared/feature-menu.js';
import { renderCodeforcesMenu } from './menu.js';
import { renderCodeforcesProfileCard, renderCodeforcesRatingChart } from './render.js';

import { CodeforcesStore, ensureCodeforcesTables } from './store.js';
import { renderCodeforcesRank } from './rank.js';

export const name = 'oj-tools';
export const inject = ['puppeteer', 'database'] as const;

export interface Config {
  cacheTtlMs?: number;
  requestIntervalMs?: number;
  ratingChartWidth?: number;
  ratingChartHeight?: number;
}

export const Config: Schema<Config> = Schema.object({
  cacheTtlMs: Schema.natural().min(1).default(300000).description('Codeforces 查询结果进程内缓存时间（毫秒）。'),
  requestIntervalMs: Schema.natural().min(1).default(2100).description('Codeforces API 最小请求间隔（毫秒）。'),
  ratingChartWidth: Schema.natural().min(1).default(1789).description('rating 历史图宽度。'),
  ratingChartHeight: Schema.natural().min(1).default(838).description('rating 历史图高度。'),
});

interface RuntimeConfig {
  cacheTtlMs: number;
  requestIntervalMs: number;
  ratingChartWidth: number;
  ratingChartHeight: number;
}

function requireNaturalConfig(config: Config, key: keyof Config): number {
  const value = config[key];
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 1) {
    throw new Error(`Codeforces 配置缺失或非法：${String(key)}。`);
  }
  return Math.floor(parsed);
}

function toRuntimeConfig(config: Config): RuntimeConfig {
  return {
    cacheTtlMs: requireNaturalConfig(config, 'cacheTtlMs'),
    requestIntervalMs: requireNaturalConfig(config, 'requestIntervalMs'),
    ratingChartWidth: requireNaturalConfig(config, 'ratingChartWidth'),
    ratingChartHeight: requireNaturalConfig(config, 'ratingChartHeight'),
  };
}

export type CodeforcesCommand =
  | { kind: 'menu' }
  | { kind: 'rank'; page: number }
  | { kind: 'profile' | 'rating' | 'submissions'; handle: string }
  | { kind: 'contests'; mode: ContestQueryMode }
  | { kind: 'invalid'; message: string };

export function parseCodeforcesCommand(command: 'cf' | 'rating' | 'sub' | 'ct' | 'rank', input = ''): CodeforcesCommand {
  const value = input.trim();
  if (command === 'rank') {
    if (value && (!/^[1-9]\d*$/u.test(value) || !Number.isSafeInteger(Number(value)))) return { kind: 'invalid', message: '试试：rank、rank 2' };
    return { kind: 'rank', page: value ? Number(value) : 1 };
  }
  if (command === 'ct') {
    const modes: Record<string, ContestQueryMode> = { '': 'upcoming', '即将开始': 'upcoming', '进行中': 'running', '已结束': 'recent_finished' };
    if (!Object.hasOwn(modes, value)) return { kind: 'invalid', message: '试试：ct、ct 进行中、ct 已结束' };
    return { kind: 'contests', mode: modes[value] };
  }
  if (command === 'cf' && !value) return { kind: 'menu' };
  if (!value || /\s/u.test(value)) return { kind: 'invalid', message: `试试：${command} tourist` };
  return { kind: command === 'cf' ? 'profile' : command === 'rating' ? 'rating' : 'submissions', handle: value };
}

function timestamp(seconds: number | null): string {
  if (seconds == null) return '时间未公布';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short', hour12: false,
  }).format(new Date(seconds * 1000));
}

export function apply(ctx: Context, config: Config = {}): void {
  const runtime = toRuntimeConfig(config);
  ensureCodeforcesTables(ctx);
  const store = new CodeforcesStore(ctx.database);
  const { puppeteer } = ctx as unknown as { puppeteer: FeatureMenuPuppeteerLike };
  const provider = new CodeforcesProvider(runtime);
  const logger = ctx.logger('codeforces');
  async function query(operation: string, run: () => Promise<string | h[]>): Promise<string | h[]> {
    try {
      const result = await run();
      return typeof result === 'string' ? [h.text(result)] : result;
    } catch (error) {
      logger.warn('%s失败：%s', operation, error);
      return [h.text(`${operation}失败：${error instanceof Error ? error.message : String(error)}`)];
    }
  }

  async function execute(command: CodeforcesCommand) {
    if (command.kind === 'invalid') return command.message;
    if (command.kind === 'menu') return query('Codeforces 菜单生成', async () => [await renderCodeforcesMenu(puppeteer)]);
    if (command.kind === 'rank') return query('Codeforces 排行榜生成', async () => {
      const ranking = await store.ranking(command.page);
      const details = await provider.getRankingDetails(ranking.entries.map(entry => entry.handle));
      return [await renderCodeforcesRank(puppeteer, ranking, details)];
    });
    if (command.kind === 'profile') {
      return query('Codeforces 用户资料查询', async () => {
        const profile = await provider.getUserProfile(command.handle);
        await store.record('profile', profile.handle, profile.rating, profile);
        const card = await renderCodeforcesProfileCard(profile);
        return [h.image(card.buffer, 'image/png')];
      });
    }
    if (command.kind === 'rating') {
      return query('Codeforces Rating 查询', async () => {
        const history = await provider.getUserRatingHistory(command.handle);
        await store.record('rating', history.handle, history.currentRating, history);
        const chart = await renderCodeforcesRatingChart(history, { width: runtime.ratingChartWidth, height: runtime.ratingChartHeight });
        return [h.image(chart.buffer, 'image/png')];
      });
    }
    if (command.kind === 'submissions') {
      return query('Codeforces 最近提交查询', async () => {
        const items = await provider.getUserRecentSubmissions(command.handle, 5);
        await store.record('submissions', command.handle, null, items);
        if (!items.length) return `${command.handle} 暂无提交记录。`;
        return `${command.handle} 最近提交：\n` + items.map(item =>
          `${item.contestId ?? ''}${item.problemIndex} ${item.problemName} · ${item.verdict}`,
        ).join('\n');
      });
    }
    if (command.kind === 'contests') {
      return query('Codeforces 比赛查询', async () => {
        const items = await provider.listContests(command.mode, 5);
        await store.record('contests', '', null, { mode: command.mode, items });
        if (!items.length) return '暂无符合条件的比赛。';
        return 'Codeforces 比赛（北京时间）：\n' + items.map(item =>
          `${item.name}\n${timestamp(item.startTimeSeconds)}\nhttps://codeforces.com/contest/${item.id}`,
        ).join('\n\n');
      });
    }
  }

  for (const [name, description] of [['cf', 'Codeforces 资料与菜单'], ['rating', 'Codeforces Rating 曲线'], ['sub', 'Codeforces 最近提交'], ['ct', 'Codeforces 比赛'], ['rank', 'Codeforces 排行榜']] as const) {
    ctx.command(`${name} [input:text]`, description)
      .check(({ options = {} }) => Object.keys(options).length ? `试试：${name}${name === 'rank' || name === 'ct' ? '' : ' tourist'}` : undefined)
      .action((_, input = '') => execute(parseCodeforcesCommand(name, input)));
  }
}
