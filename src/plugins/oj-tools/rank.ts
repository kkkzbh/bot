import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { h } from 'koishi';
import { createCanvas } from '@napi-rs/canvas';
import { loadAvatar } from './render.js';
import type { FeatureMenuPuppeteerLike } from '../../shared/feature-menu.js';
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

export interface RankCardPage extends Omit<RankingPage, 'entries'> {
  entries: (RankingPage['entries'][number] & { avatarDataUrl: string | null; lastSubmittedAt: number | null })[];
}

function medal(rank: number, rating: number | null): string {
  const colors = [
    ['#e7b954', '#ae7720', '#fff1bf'],
    ['#bfcbd7', '#73889e', '#f4f7fb'],
    ['#c88b64', '#915839', '#f8d4b8'],
  ];
  if (rating === null || rank > 3) return '<span class="medal-space"></span>';
  const [fill, stroke, shine] = colors[rank - 1];
  return `<svg class="medal" role="img" aria-label="${['金牌', '银牌', '铜牌'][rank - 1]}" viewBox="0 0 28 36"><path d="M6 2h6l3 12-6 3z" fill="#7695b8"/><path d="M16 2h6l-3 15-6-3z" fill="#a6bbd1"/><circle cx="14" cy="23" r="11" fill="${fill}" stroke="${stroke}"/><circle cx="14" cy="23" r="8" fill="none" stroke="${shine}"/><path d="m14 17 1.7 3.5 3.8.5-2.8 2.7.7 3.8-3.4-1.8-3.4 1.8.7-3.8L8.5 21l3.8-.5z" fill="${shine}"/></svg>`;
}

export async function prepareRankCard(result: RankingPage, details: Map<string, { avatarUrl: string | null; lastSubmittedAt: number | null }>): Promise<RankCardPage> {
  const entries = await Promise.all(result.entries.map(async entry => {
    const detail = details.get(entry.handle.toLowerCase());
    if (detail === undefined) throw new Error(`Codeforces 头像资料缺失：${entry.handle}`);
    const avatar = await loadAvatar(detail.avatarUrl);
    let avatarDataUrl: string | null = null;
    if (avatar) {
      const canvas = createCanvas(96, 96);
      const side = Math.min(avatar.width, avatar.height);
      canvas.getContext('2d').drawImage(avatar, (avatar.width - side) / 2, (avatar.height - side) / 2, side, side, 0, 0, 96, 96);
      avatarDataUrl = canvas.toDataURL('image/png');
    }
    return { ...entry, avatarDataUrl, lastSubmittedAt: detail.lastSubmittedAt };
  }));
  return { ...result, entries };
}

function submissionTime(seconds: number | null): string {
  if (seconds === null) return '<span class="no-submission">暂无提交</span>';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(seconds * 1000));
  const value = (type: string) => parts.find(part => part.type === type)!.value;
  return `<span>${value('year')}-${value('month')}-${value('day')}</span><small>${value('hour')}:${value('minute')}</small>`;
}

export function renderCodeforcesRankHtml(result: RankCardPage): string {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
  *{box-sizing:border-box}body{margin:0;padding:24px;background:#edf1f6;font-family:Inter,"Noto Sans CJK SC","Microsoft YaHei",sans-serif;color:#24354b}
  #rank-card{width:880px;background:#fff;border:1px solid #e1e7ee;border-radius:28px;overflow:hidden}
  header{padding:36px 38px 28px;background:linear-gradient(120deg,#f5f9ff,#fff);border-bottom:1px solid #e9edf3;display:flex;justify-content:space-between;align-items:center}
  .brand{font-size:15px;letter-spacing:2px;color:#6682a1;margin-bottom:8px}h1{font-size:32px;margin:0;font-weight:750;letter-spacing:1px}.mark{display:flex;align-items:flex-end;gap:5px;height:40px}.mark i{display:block;width:9px;border-radius:3px;background:#d8a644;height:25px}.mark i:nth-child(2){background:#699dd0;height:39px}.mark i:nth-child(3){background:#cf6c79;height:31px}
  main{padding:10px 38px 12px}.labels,.row{display:grid;grid-template-columns:80px minmax(0,1fr) 90px 132px;align-items:center;gap:14px}.labels{height:48px;font-size:13px;color:#98a3af}.labels span:nth-child(n+3),.score{text-align:right}.row{height:76px;border-top:1px solid #edf0f4}.position{display:flex;align-items:center;gap:8px;font-size:18px;color:#98a3af;font-variant-numeric:tabular-nums}.top .position{font-weight:750;color:#63758b}.medal,.medal-space{width:25px;height:33px;flex:none}.identity{display:flex;align-items:center;gap:14px;min-width:0}.avatar{width:44px;height:44px;border-radius:50%;object-fit:cover;flex:none;box-shadow:0 0 0 1px #e7edf4}.avatar-empty{display:grid;place-items:center;background:#edf2f8;color:#7890ab;font-size:18px;font-weight:600}.handle{font-size:23px;font-weight:650;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.score{font-size:25px;font-weight:750;font-variant-numeric:tabular-nums}.unrated{font-size:16px;font-weight:500}.empty{padding:54px 0;text-align:center;font-size:20px;color:#708298;line-height:2}
  .submitted{text-align:right;font-size:16px;color:#667b91;font-variant-numeric:tabular-nums;line-height:1.5}.submitted small{display:block;font-size:14px;color:#98a3af}.no-submission{font-size:14px;color:#98a3af}
  footer{border-top:1px solid #e9edf3;padding:20px 38px;display:flex;justify-content:space-between;gap:20px;font-size:13px;color:#8c98a7;background:#fbfcfe}
  </style></head><body><article id="rank-card"><header><div><div class="brand">CODEFORCES</div><h1>Rating 排行榜</h1></div><div class="mark"><i></i><i></i><i></i></div></header><main>${result.total ? `<div class="labels"><span>名次</span><span>用户名</span><span>Rating</span><span>最近提交</span></div>${result.entries.map(entry => `<div class="row${entry.rank <= 3 && entry.rating !== null ? ' top' : ''}"><span class="position">${medal(entry.rank, entry.rating)}${entry.rating === null ? '—' : String(entry.rank).padStart(2, '0')}</span><div class="identity">${entry.avatarDataUrl ? `<img class="avatar" src="${escape(entry.avatarDataUrl)}" alt="">` : `<span class="avatar avatar-empty">${escape(entry.handle.slice(0, 1).toUpperCase())}</span>`}<span class="handle" style="color:${color(entry.rating)}">${escape(entry.handle)}</span></div><span class="score${entry.rating === null ? ' unrated' : ''}" style="color:${color(entry.rating)}">${entry.rating ?? '未定级'}</span><div class="submitted">${submissionTime(entry.lastSubmittedAt)}</div></div>`).join('')}` : '<div class="empty">暂无收录<br>发送 cf 用户名，即可加入</div>'}</main><footer><span>${result.total ? `${result.total} 位用户 · 提交时间为北京时间` : '查询资料后自动收录'}</span><span>${result.pages > 1 ? `${result.page} / ${result.pages} · rank ${result.page < result.pages ? result.page + 1 : 1} 翻页` : 'cf 用户名 · 更新资料'}</span></footer></article></body></html>`;
}

export async function renderCodeforcesRank(puppeteer: FeatureMenuPuppeteerLike, result: RankingPage, details: Map<string, { avatarUrl: string | null; lastSubmittedAt: number | null }>) {
  const card = await prepareRankCard(result, details);
  const directory = await mkdtemp(join(tmpdir(), 'qqbot-cf-rank-'));
  try {
    const file = join(directory, 'rank.html');
    await writeFile(file, renderCodeforcesRankHtml(card), 'utf8');
    const page = await puppeteer.page();
    try {
      await page.setViewport?.({ width: 928, height: 1200, deviceScaleFactor: 2 });
      await page.goto(pathToFileURL(file).href, { waitUntil: 'networkidle0' });
      const root = await page.$('#rank-card');
      const box = await root?.boundingBox();
      if (!box) throw new Error('Codeforces 排行榜卡片布局失败。');
      const buffer = await page.screenshot({ type: 'png', clip: box });
      return h.image(Buffer.from(buffer), 'image/png');
    } finally { await page.close(); }
  } finally { await rm(directory, { recursive: true, force: true }); }
}
