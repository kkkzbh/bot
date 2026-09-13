import { Context, Schema, h } from 'koishi';
import { CodeforcesProvider, type ContestQueryMode } from './provider.js';
import type { FeatureMenuPuppeteerLike } from '../shared/feature-menu.js';
import { renderCodeforcesMenu } from './menu.js';
import { renderCodeforcesProfileCard, renderCodeforcesRatingChart } from './render.js';

export const name = 'oj-tools';
export const inject = ['puppeteer'] as const;

export interface Config {
  cacheTtlMs?: number;
  requestIntervalMs?: number;
  ratingChartWidth?: number;
  ratingChartHeight?: number;
}

export const Config: Schema<Config> = Schema.object({
  cacheTtlMs: Schema.natural().description('Codeforces 查询结果进程内缓存时间（毫秒）。'),
  requestIntervalMs: Schema.natural().description('Codeforces API 最小请求间隔（毫秒）。'),
  ratingChartWidth: Schema.natural().description('rating 历史图宽度。'),
  ratingChartHeight: Schema.natural().description('rating 历史图高度。'),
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
    throw new Error(`Codeforces 配置缺失或非法：${String(key)}。默认值必须由 koishi.yml 显式传入。`);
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
  | { kind: 'profile' | 'rating' | 'submissions'; handle: string }
  | { kind: 'contests'; mode: ContestQueryMode }
  | { kind: 'invalid'; message: string };

export function parseCodeforcesCommand(input = ''): CodeforcesCommand {
  const parts = input.trim().split(/\s+/u).filter(Boolean);
  if (!parts.length) return { kind: 'menu' };
  const [action, target] = parts;
  if (action === '比赛') {
    const modes: Record<string, ContestQueryMode> = { '即将开始': 'upcoming', '进行中': 'running', '已结束': 'recent_finished' };
    if (parts.length > 2 || (target && !modes[target])) return { kind: 'invalid', message: '试试：cf 比赛、cf 比赛 进行中、cf 比赛 已结束' };
    return { kind: 'contests', mode: target ? modes[target] : 'upcoming' };
  }
  if (action === '趋势' || action === '提交') {
    if (parts.length !== 2) return { kind: 'invalid', message: `试试：cf ${action} tourist` };
    return { kind: action === '趋势' ? 'rating' : 'submissions', handle: target };
  }
  if (parts.length !== 1) return { kind: 'invalid', message: '查资料请发送 cf 用户名，例如 cf tourist；发送 cf 查看菜单。' };
  return { kind: 'profile', handle: action };
}

function timestamp(seconds: number | null): string {
  if (seconds == null) return '时间未公布';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short', hour12: false,
  }).format(new Date(seconds * 1000));
}

export function apply(ctx: Context, config: Config = {}): void {
  const runtime = toRuntimeConfig(config);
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

  ctx.command('cf [query:text]', 'Codeforces 查询')
    .action(async (_, input = '') => {
      const command = parseCodeforcesCommand(input);
      if (command.kind === 'invalid') return command.message;
      if (command.kind === 'menu') return query('Codeforces 菜单生成', async () => [await renderCodeforcesMenu(puppeteer)]);
      if (command.kind === 'profile') {
        return query('Codeforces 用户资料查询', async () => {
          const profile = await provider.getUserProfile(command.handle);
          const card = await renderCodeforcesProfileCard(profile);
          return [h.image(card.buffer, 'image/png')];
        });
      }
      if (command.kind === 'rating') {
        return query('Codeforces Rating 查询', async () => {
          const history = await provider.getUserRatingHistory(command.handle);
          const chart = await renderCodeforcesRatingChart(history, { width: runtime.ratingChartWidth, height: runtime.ratingChartHeight });
          return [h.image(chart.buffer, 'image/png')];
        });
      }
      if (command.kind === 'submissions') {
        return query('Codeforces 最近提交查询', async () => {
          const items = await provider.getUserRecentSubmissions(command.handle, 5);
          if (!items.length) return `${command.handle} 暂无提交记录。`;
          return `${command.handle} 最近提交：\n` + items.map(item =>
            `${item.contestId ?? ''}${item.problemIndex} ${item.problemName} · ${item.verdict}`,
          ).join('\n');
        });
      }
      if (command.kind === 'contests') {
        return query('Codeforces 比赛查询', async () => {
          const items = await provider.listContests(command.mode, 5);
          if (!items.length) return '暂无符合条件的比赛。';
          return 'Codeforces 比赛（北京时间）：\n' + items.map(item =>
            `${item.name}\n${timestamp(item.startTimeSeconds)}\nhttps://codeforces.com/contest/${item.id}`,
          ).join('\n\n');
        });
      }
    });
}
