import { Context, Schema, h } from 'koishi';
import { CodeforcesProvider, type ContestQueryMode } from './provider.js';
import type { FeatureMenuPuppeteerLike } from '../../shared/feature-menu.js';
import { buildCodeforcesMenuView, renderCodeforcesMenu } from './menu.js';
import { renderCodeforcesProfileCard, renderCodeforcesRatingChart } from './render.js';

import { featureMenuContext } from '../../shared/feature-menu.js';
import { featureReply, featureText, featureViewText, resolveFeatureReply } from '../../shared/feature-reply.js';
import { FeatureCommands } from '../../shared/feature-commands.js';
import type { NativeFeatureReply } from '../../types/native-feature-chat.js';
import { CodeforcesStore, ensureCodeforcesTables } from './store.js';
import { renderCodeforcesRank } from './rank.js';

export const name = 'oj-tools';
export const inject = ['puppeteer', 'database', 'nativeFeatureChat'] as const;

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
  async function query(operation: string, run: () => Promise<string | NativeFeatureReply>) {
    try {
      const result = await run();
      return { ...resolveFeatureReply(result), success: true };
    } catch (error) {
      logger.warn('%s失败：%s', operation, error);
      return { ...featureText(`${operation}失败：${error instanceof Error ? error.message : String(error)}`), success: false };
    }
  }

  async function execute(command: CodeforcesCommand) {
    if (command.kind === 'invalid') return { ...featureText(command.message), success: false };
    if (command.kind === 'menu') return query('Codeforces 菜单生成', async () => featureReply([await renderCodeforcesMenu(puppeteer)], featureMenuContext(buildCodeforcesMenuView())));
    if (command.kind === 'rank') return query('Codeforces 排行榜生成', async () => {
      const ranking = await store.ranking(command.page);
      const details = await provider.getRankingDetails(ranking.entries.map(entry => entry.handle));
      return featureReply([await renderCodeforcesRank(puppeteer, ranking, details)], featureViewText('Codeforces 排行榜', {
        ...ranking, entries: ranking.entries.map(entry => ({ ...entry, 最近提交: timestamp(details.get(entry.handle.toLowerCase())!.lastSubmittedAt) })),
      }));
    });
    if (command.kind === 'profile') {
      return query('Codeforces 用户资料查询', async () => {
        const profile = await provider.getUserProfile(command.handle);
        await store.record('profile', profile.handle, profile.rating, profile);
        const card = await renderCodeforcesProfileCard(profile);
        return featureReply([h.image(card.buffer, 'image/png')], featureViewText('Codeforces 用户资料', {
          用户名: profile.displayName, rating: profile.rating, 等级: profile.rank, 最高分: profile.maxRating,
          stars: profile.stars, 解题总数: profile.solvedTotal, 分段解题数: profile.solvedBuckets,
        }));
      });
    }
    if (command.kind === 'rating') {
      return query('Codeforces Rating 查询', async () => {
        const history = await provider.getUserRatingHistory(command.handle);
        await store.record('rating', history.handle, history.currentRating, history);
        const chart = await renderCodeforcesRatingChart(history, { width: runtime.ratingChartWidth, height: runtime.ratingChartHeight });
        return featureReply([h.image(chart.buffer, 'image/png')], featureViewText('Codeforces Rating 历史', {
          用户名: history.displayName, 当前分数: history.currentRating, 最高分: history.maxRating,
          历史: history.points.map(point => ({ 时间: timestamp(point.timestamp), rating: point.newRating })),
        }));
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

  const commands = new FeatureCommands<CodeforcesCommand>(ctx, {
    id: 'oj-tools', title: 'Codeforces', description: 'Codeforces 资料、Rating 曲线、提交、赛程和已收录用户排名。',
    commandId: command => command.kind,
    reference: () => 'cf：菜单；cf tourist：用户资料；rating tourist：Rating 历史；sub tourist：最近提交。ct 默认即将开始，也支持 ct 进行中、ct 已结束。rank 默认第一页，rank 2 翻页；排行榜来自已查询收录的用户。',
  }, async (_session, command) => {
    const result = await execute(command);
    if (!result) throw new Error('Unknown Codeforces command.');
    return result;
  });
  for (const [name, description] of [['cf', 'Codeforces 资料与菜单'], ['rating', 'Codeforces Rating 曲线'], ['sub', 'Codeforces 最近提交'], ['ct', 'Codeforces 比赛'], ['rank', 'Codeforces 排行榜']] as const) {
    commands.add(`${name} [input:text]`, description, input => parseCodeforcesCommand(name, input));
  }
}
