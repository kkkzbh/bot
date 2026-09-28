import { h, type Fragment } from 'koishi';
import type Puppeteer from 'koishi-plugin-puppeteer';
import type { MemoryFact, MemoryProfile, MemorySensitivity } from '../../types/memory.js';

export const MEMORY_PAGE_SIZE = 8;

/** Only data visible in the destination conversation crosses the rendering boundary. */
export interface MemoryCardView {
  displayName: string;
  isDirect: boolean;
  profile: string;
  profilePending: boolean;
  relationship: string;
  facts: { id: number; content: string; sensitivity: MemorySensitivity }[];
  visibleCount: number;
  hiddenCount: number;
  page: number;
  pages: number;
  privateOpen: boolean;
}

export type MemoryCardRenderer = (view: MemoryCardView) => Promise<Fragment>;

export function buildMemoryCardView(input: {
  displayName: string;
  isDirect: boolean;
  facts: MemoryFact[];
  profile?: MemoryProfile;
  page: number;
  privateOpen: boolean;
}): MemoryCardView {
  const visible = input.facts.filter((fact) => input.isDirect || fact.sensitivity === 'open');
  const pages = Math.max(1, Math.ceil(visible.length / MEMORY_PAGE_SIZE));
  if (!Number.isSafeInteger(input.page) || input.page < 1 || input.page > pages) {
    throw new Error(`记忆共 ${pages} 页，请发送“记忆 <页码>”查看。`);
  }
  return {
    displayName: input.displayName,
    isDirect: input.isDirect,
    profile: input.profile?.profile ?? '',
    profilePending: input.profile?.dirty ?? false,
    relationship: input.isDirect ? input.profile?.relationship ?? '' : '',
    facts: visible.slice((input.page - 1) * MEMORY_PAGE_SIZE, input.page * MEMORY_PAGE_SIZE)
      .map(({ id, content, sensitivity }) => ({ id, content, sensitivity })),
    visibleCount: visible.length,
    hiddenCount: input.facts.length - visible.length,
    page: input.page,
    pages,
    privateOpen: input.privateOpen,
  };
}

function escapeHtml(value: string | number): string {
  return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
}

export function renderMemoryCardHtml(view: MemoryCardView): string {
  const scope = view.isDirect ? '私聊 · 全部记忆' : '群聊 · 公开记忆';
  const profile = view.profile || (view.profilePending ? '画像正在等待整理。' : '尚未形成画像。');
  const badges = { open: '公开', private: '私聊', sensitive: '敏感' };
  const rows = view.facts.map((fact) => `<li><div class="fact-meta"><b>F${fact.id}</b><span>${badges[fact.sensitivity]}</span></div><p>${escapeHtml(fact.content)}</p></li>`).join('');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src 'none'">
<title>我的记忆</title><style>
*{box-sizing:border-box}html,body{margin:0;padding:0;width:720px;background:#f5f4ef;color:#263a35;font-family:"Noto Sans CJK SC","Microsoft YaHei",sans-serif;font-size:20px;line-height:1.65}
#memory-card{width:720px;padding:32px;background:linear-gradient(150deg,#edf5ef 0%,#f8f7f2 40%,#f5f4ef 100%)}
header{display:flex;justify-content:space-between;gap:20px;align-items:center;margin-bottom:24px}h1{font-size:34px;letter-spacing:2px;margin:0 0 4px}h2{font-size:21px;margin:0 0 12px}p{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}.name{color:#61746c;font-size:18px;max-width:400px;overflow-wrap:anywhere}.scope{background:#dce9df;color:#365b48;border:1px solid #cadbcf;border-radius:20px;padding:5px 14px;font-size:16px;white-space:nowrap}
.panel{background:#fffefa;border:1px solid #dfe5db;border-radius:18px;padding:22px 24px;margin-top:16px}.muted{color:#758179;font-size:17px}.pending{font-size:15px;font-weight:normal;color:#788777;margin-left:12px}.section-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px}ul{list-style:none;padding:0;margin:0}li{padding:15px 0;border-top:1px solid #edf0e9}li:first-child{border-top:0;padding-top:2px}li:last-child{padding-bottom:0}.fact-meta{display:flex;gap:10px;align-items:center;margin-bottom:4px;font-size:15px}.fact-meta b{color:#3c7058;letter-spacing:.5px}.fact-meta span{font-size:13px;border:1px solid #e1e5dc;padding:0 7px;border-radius:5px;color:#788478}.notice{margin-top:15px;padding-top:14px;border-top:1px solid #edf0e9;color:#7d755c;font-size:17px}.pager{display:flex;justify-content:space-between;gap:12px;margin-top:18px;color:#61746c;font-size:17px}footer{padding:20px 3px 0;color:#62766a;font-size:16px}footer p+p{margin-top:7px}code{font-family:inherit;color:#365b48;background:#e6ece2;border-radius:4px;padding:1px 5px}.privacy{font-weight:600;color:#365b48;margin-bottom:8px}
</style></head><body><main id="memory-card">
<header><div><h1>我的记忆</h1><div class="name">${escapeHtml(view.displayName)}</div></div><span class="scope">${scope}</span></header>
<section class="panel"><h2>关于你${view.profile && view.profilePending ? '<span class="pending">待更新</span>' : ''}</h2><p${view.profile ? '' : ' class="muted"'}>${escapeHtml(profile)}</p></section>
${view.relationship ? `<section class="panel"><h2>我们的近期互动</h2><p>${escapeHtml(view.relationship)}</p></section>` : ''}
<section class="panel"><div class="section-head"><h2>记住的事</h2><span class="muted">${view.visibleCount} 条${view.isDirect ? '' : '公开记忆'}</span></div>
${rows ? `<ul>${rows}</ul>` : `<p class="muted">${view.hiddenCount ? '目前没有可在群里展示的记忆。' : '还没有记住关于你的事情。'}</p>`}
${view.hiddenCount ? `<p class="notice">另有 ${view.hiddenCount} 条私聊或敏感记忆，请私聊发送“记忆”查看。</p>` : ''}
<div class="pager"><span>第 ${view.page} / ${view.pages} 页</span>${view.pages > 1 ? `<span>发送“记忆 ${view.page < view.pages ? view.page + 1 : 1}”${view.page < view.pages ? '查看下一页' : '返回首页'}</span>` : ''}</div></section>
<footer><p class="privacy">私聊内容在群内使用：${view.privateOpen ? '已开放（敏感内容除外）' : '已关闭'}</p>
<p>群内卡片始终只展示公开内容。<br>发送 <code>记忆 ${view.privateOpen ? '关闭私聊' : '开放私聊'}</code> 修改使用范围。</p>
<p><code>忘记 F编号</code> 删除一条 · <code>忘掉我</code> 删除全部</p></footer>
</main></body></html>`;
}

export async function renderMemoryCardImage(puppeteer: Pick<Puppeteer, 'page'>, view: MemoryCardView): Promise<Fragment> {
  const page = await puppeteer.page();
  try {
    await page.setViewport({ width: 720, height: 1200, deviceScaleFactor: 1.5 });
    await page.setContent(renderMemoryCardHtml(view), { waitUntil: 'load' });
    const card = await page.$('#memory-card');
    if (!card) throw new Error('记忆卡片渲染失败：缺少卡片元素');
    const box = await card.boundingBox();
    if (!box) throw new Error('记忆卡片渲染失败：无法获取卡片尺寸');
    return h.image(Buffer.from(await page.screenshot({ type: 'png', clip: { ...box, height: Math.ceil(box.height) } })), 'image/png');
  } finally {
    await page.close();
  }
}

/** Model text is derived exclusively from the same visibility-filtered card view. */
export function memoryCardContext(view: MemoryCardView): string {
  return [
    `我的记忆 · ${view.displayName} · ${view.isDirect ? '私聊 · 全部记忆' : '群聊 · 公开记忆'}`,
    `关于你：${view.profile || (view.profilePending ? '画像正在等待整理。' : '尚未形成画像。')}${view.profile && view.profilePending ? '（待更新）' : ''}`,
    view.relationship ? `我们的近期互动：${view.relationship}` : '',
    `记住的事：${view.visibleCount} 条${view.isDirect ? '' : '公开记忆'}，第 ${view.page} / ${view.pages} 页`,
    view.facts.length ? view.facts.map(fact => `F${fact.id} ${fact.content}`).join('\n')
      : view.hiddenCount ? '目前没有可在群里展示的记忆。' : '还没有记住关于你的事情。',
    view.hiddenCount ? `另有 ${view.hiddenCount} 条私聊或敏感记忆，请私聊查看。` : '',
    `私聊内容在群内使用：${view.privateOpen ? '已开放（敏感内容除外）' : '已关闭'}`,
    '群内卡片只展示公开内容。记忆 开放私聊 / 记忆 关闭私聊：修改使用范围；忘记 F编号：删除一条；忘掉我：删除全部。',
  ].filter(Boolean).join('\n');
}
