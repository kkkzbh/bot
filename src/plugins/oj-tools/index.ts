import { Context, Schema, h } from 'koishi';
import { CodeforcesProvider, type ContestQueryMode } from './provider.js';
import { renderCodeforcesProfileCard, renderCodeforcesRatingChart } from './render.js';

export const name = 'oj-tools';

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

const HELP = [
  'Codeforces 查询命令：',
  'cf.profile <用户名> — 用户资料卡',
  'cf.rating <用户名> — Rating 历史图',
  'cf.submissions <用户名> [数量] — 最近提交（默认 10，最多 20）',
  'cf.contests [状态] [数量] — 比赛列表（默认 upcoming、10 条）',
  '比赛状态：upcoming（即将开始）、running（进行中）、recent_finished（已结束）',
].join('\n');

function validLimit(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= 20;
}

function timestamp(seconds: number | null): string {
  if (seconds == null) return '时间未公布';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short', hour12: false,
  }).format(new Date(seconds * 1000));
}

export function apply(ctx: Context, config: Config = {}): void {
  const runtime = toRuntimeConfig(config);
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

  ctx.command('cf', 'Codeforces 查询').action(() => HELP);
  ctx.command('cf.profile <handle:string>', 'Codeforces 用户资料卡')
    .action(async (_, handle) => {
      if (!handle?.trim()) return '用法：cf.profile <用户名>';
      return query('Codeforces 用户资料查询', async () => {
        const profile = await provider.getUserProfile(handle.trim());
        const card = await renderCodeforcesProfileCard(profile);
        return [h.image(card.buffer, 'image/png'), h.text(`\n${profile.handle}：Rating ${profile.rating ?? 'Unrated'}，${profile.rank}，最高 ${profile.maxRating ?? 'Unrated'}，已通过 ${profile.solvedTotal} 题。`)];
      });
    });
  ctx.command('cf.rating <handle:string>', 'Codeforces Rating 历史图')
    .action(async (_, handle) => {
      if (!handle?.trim()) return '用法：cf.rating <用户名>';
      return query('Codeforces Rating 查询', async () => {
        const history = await provider.getUserRatingHistory(handle.trim());
        const chart = await renderCodeforcesRatingChart(history, {
          width: runtime.ratingChartWidth, height: runtime.ratingChartHeight,
        });
        return [h.image(chart.buffer, 'image/png'), h.text(`\n${history.handle}：当前 ${history.currentRating ?? 'Unrated'}，最高 ${history.maxRating ?? 'Unrated'}，共 ${history.points.length} 场评分比赛。`)];
      });
    });
  ctx.command('cf.submissions <handle:string> [limit:number]', 'Codeforces 最近提交')
    .action(async (_, handle, limit = 10) => {
      if (!handle?.trim()) return '用法：cf.submissions <用户名> [数量]';
      if (!validLimit(limit)) return '数量必须是 1–20 的整数。';
      return query('Codeforces 最近提交查询', async () => {
        const items = await provider.getUserRecentSubmissions(handle.trim(), limit);
        if (!items.length) return `${handle.trim()} 暂无提交记录。`;
        return [h.text(`${handle.trim()} 最近提交（北京时间）：\n` + items.map(item =>
          `${timestamp(item.submittedAt)} · ${item.contestId ?? ''}${item.problemIndex} ${item.problemName} · ${item.verdict} · ${item.language}`,
        ).join('\n'))];
      });
    });
  ctx.command('cf.contests [mode:string] [limit:number]', 'Codeforces 比赛列表')
    .action(async (_, mode = 'upcoming', limit = 10) => {
      if (!['upcoming', 'running', 'recent_finished'].includes(mode)) {
        return '比赛状态须为 upcoming、running 或 recent_finished。';
      }
      if (!validLimit(limit)) return '数量必须是 1–20 的整数。';
      return query('Codeforces 比赛查询', async () => {
        const items = await provider.listContests(mode as ContestQueryMode, limit);
        if (!items.length) return '暂无符合条件的比赛。';
        return [h.text('Codeforces 比赛（北京时间）：\n' + items.map(item =>
          `${item.name}\n${timestamp(item.startTimeSeconds)} · 时长 ${item.durationSeconds == null ? '未公布' : `${Math.round(item.durationSeconds / 60)} 分钟`}\nhttps://codeforces.com/contest/${item.id}`,
        ).join('\n\n'))];
      });
    });
}
