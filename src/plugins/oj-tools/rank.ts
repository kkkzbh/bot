import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { h } from 'koishi';
import type { FeatureMenuPuppeteerLike } from '../shared/feature-menu.js';
import type { RankingPage } from './store.js';

function escape(value: string): string {
  return value.replace(/[&<>"']/gu, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);
}

function color(rating: number | null): string {
  if (rating === null || rating < 1200) return '#75818e';
  if (rating < 1400) return '#408768';
  if (rating < 1600) return '#35989b';
  if (rating < 1900) return '#477bc0';
  if (rating < 2100) return '#995abd';
  if (rating < 2400) return '#c8862b';
  return '#ce5660';
}

export function renderCodeforcesRankHtml(result: RankingPage): string {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
  *{box-sizing:border-box}body{margin:0;padding:24px;background:#edf1f6;font-family:Inter,"Noto Sans CJK SC","Microsoft YaHei",sans-serif;color:#24354b}
  #rank-card{width:720px;background:#fff;border:1px solid #e1e7ee;border-radius:28px;overflow:hidden}
  header{padding:36px 38px 28px;background:linear-gradient(120deg,#f5f9ff,#fff);border-bottom:1px solid #e9edf3;display:flex;justify-content:space-between;align-items:center}
  .brand{font-size:15px;letter-spacing:2px;color:#6682a1;margin-bottom:8px}h1{font-size:32px;margin:0;font-weight:750;letter-spacing:1px}.mark{display:flex;align-items:flex-end;gap:5px;height:40px}.mark i{display:block;width:9px;border-radius:3px;background:#d8a644;height:25px}.mark i:nth-child(2){background:#699dd0;height:39px}.mark i:nth-child(3){background:#cf6c79;height:31px}
  main{padding:10px 38px 12px}.labels,.row{display:grid;grid-template-columns:64px 1fr 108px;align-items:center;gap:14px}.labels{height:48px;font-size:13px;color:#98a3af}.labels span:last-child,.score{text-align:right}.row{height:68px;border-top:1px solid #edf0f4}.position{font-size:18px;color:#98a3af;font-variant-numeric:tabular-nums}.top .position{color:#b88834;font-weight:750}.handle{font-size:23px;font-weight:650;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.score{font-size:25px;font-weight:750;font-variant-numeric:tabular-nums}.unrated{font-size:16px;font-weight:500}.empty{padding:54px 0;text-align:center;font-size:20px;color:#708298;line-height:2}
  footer{border-top:1px solid #e9edf3;padding:20px 38px;display:flex;justify-content:space-between;gap:20px;font-size:13px;color:#8c98a7;background:#fbfcfe}
  </style></head><body><article id="rank-card"><header><div><div class="brand">CODEFORCES</div><h1>Rating 排行榜</h1></div><div class="mark"><i></i><i></i><i></i></div></header><main>${result.total ? `<div class="labels"><span>名次</span><span>用户名</span><span>Rating</span></div>${result.entries.map(entry => `<div class="row${entry.rank <= 3 && entry.rating !== null ? ' top' : ''}"><span class="position">${entry.rating === null ? '—' : String(entry.rank).padStart(2, '0')}</span><span class="handle" style="color:${color(entry.rating)}">${escape(entry.handle)}</span><span class="score${entry.rating === null ? ' unrated' : ''}" style="color:${color(entry.rating)}">${entry.rating ?? '未定级'}</span></div>`).join('')}` : '<div class="empty">暂无收录<br>发送 cf 用户名，即可加入</div>'}</main><footer><span>${result.total ? `${result.total} 位用户 · 最近查询的 Rating` : '查询资料后自动收录'}</span><span>${result.pages > 1 ? `${result.page} / ${result.pages} · rank ${result.page < result.pages ? result.page + 1 : 1} 翻页` : 'cf 用户名 · 更新资料'}</span></footer></article></body></html>`;
}

export async function renderCodeforcesRank(puppeteer: FeatureMenuPuppeteerLike, result: RankingPage) {
  const directory = await mkdtemp(join(tmpdir(), 'qqbot-cf-rank-'));
  try {
    const file = join(directory, 'rank.html');
    await writeFile(file, renderCodeforcesRankHtml(result), 'utf8');
    const page = await puppeteer.page();
    try {
      await page.setViewport?.({ width: 768, height: 1200, deviceScaleFactor: 2 });
      await page.goto(pathToFileURL(file).href, { waitUntil: 'networkidle0' });
      const root = await page.$('#rank-card');
      const box = await root?.boundingBox();
      if (!box) throw new Error('Codeforces 排行榜卡片布局失败。');
      const buffer = await page.screenshot({ type: 'png', clip: box });
      return h.image(Buffer.from(buffer), 'image/png');
    } finally { await page.close(); }
  } finally { await rm(directory, { recursive: true, force: true }); }
}
