import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { h, type Fragment } from 'koishi';
import { formatDate, taskKindLabel, type ChaoxingTaskQuery } from './deadline-service.js';
import type { ChaoxingMenuPuppeteerLike } from './menu.js';
import type { ChaoxingChapter, ChaoxingCourse } from './types.js';

export interface ChaoxingQueryCard {
  title: string;
  subtitle: string;
  updatedAt: number | null;
  metrics: Array<{ label: string; value: string | number }>;
  rows: Array<{ title: string; detail: string; badge: string; note: string; tone?: 'urgent' | 'muted' }>;
  empty: string;
  warnings: string[];
}

const PAGE_SIZE = 8;
const escape = (value: unknown) => String(value).replace(/[&<>"']/gu, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);

export function buildTaskCard(result: ChaoxingTaskQuery, title: string, now = Date.now()): ChaoxingQueryCard {
  const due = result.items.filter(item => item.endAt != null && item.endAt > now && item.endAt - now <= 86_400_000).length;
  const incomplete = result.warnings.length > 0;
  const unknown = incomplete && result.items.length === 0;
  return {
    title, subtitle: incomplete ? '已知未完成任务 · 更新未完整' : '未完成任务 · 按截止时间排序', updatedAt: result.updatedAt,
    metrics: [
      { label: incomplete ? '已知待办' : '待办', value: unknown ? '—' : result.items.length },
      { label: '24 小时内截止', value: unknown ? '—' : due },
      { label: '涉及课程', value: unknown ? '—' : new Set(result.items.map(item => `${item.courseId}:${item.classId}`)).size },
    ],
    rows: result.items.map(item => ({
      title: item.title, detail: `${taskKindLabel(item.kind)} · ${item.courseName}`,
      badge: item.status || '状态待确认',
      note: item.endAt != null ? `${item.endAt <= now ? '截止已过' : '截止'} ${formatDate(item.endAt)}` : '未提供截止时间',
      tone: item.endAt != null && item.endAt - now <= 86_400_000 ? 'urgent' : undefined,
    })),
    empty: result.warnings.length ? '暂时无法确认完整待办，请稍后查询。' : '当前没有未完成任务',
    warnings: result.warnings.map(warning => warning.replace(/\s+\[[a-z][a-z0-9_]*\](?=；|$)/gu, '')),
  };
}

export function buildCourseCard(courses: ChaoxingCourse[], now = Date.now()): ChaoxingQueryCard {
  const active = courses.filter(course => course.isRetired === 0);
  return {
    title: '学习通课程', subtitle: '当前课程', updatedAt: now,
    metrics: [{ label: '当前课程', value: active.length }, { label: '全部课程', value: courses.length }],
    rows: active.map(course => ({ title: course.name, detail: [course.className !== course.name ? course.className : '', course.teacherName].filter(Boolean).join(' · '),
      badge: '', note: `课程 ID ${course.courseId}` })),
    empty: '当前没有进行中的课程', warnings: [],
  };
}

export function buildChapterCard(course: ChaoxingCourse, chapters: ChaoxingChapter[], now = Date.now()): ChaoxingQueryCard {
  return {
    title: '学习通章节', subtitle: course.name, updatedAt: now,
    metrics: [{ label: '章节', value: chapters.length }],
    rows: chapters.map((chapter, index) => ({ title: chapter.title, detail: `第 ${index + 1} 项`, badge: '', note: '' })),
    empty: '当前课程暂无章节', warnings: [],
  };
}

export function queryCardText(view: ChaoxingQueryCard): string {
  return [view.title, view.subtitle, ...view.metrics.map(metric => `${metric.label}：${metric.value}`),
    ...view.warnings, view.rows.length ? view.rows.map(row => [row.title, row.detail, row.badge, row.note].filter(Boolean).join(' · ')).join('\n') : view.empty,
    view.updatedAt === null ? '尚无完整同步记录' : `更新于 ${formatDate(view.updatedAt)}`].join('\n');
}

export function renderQueryCardHtml(view: ChaoxingQueryCard): string[] {
  const pages = Math.max(1, Math.ceil(view.rows.length / PAGE_SIZE));
  return Array.from({ length: pages }, (_, index) => {
    const rows = view.rows.slice(index * PAGE_SIZE, (index + 1) * PAGE_SIZE);
    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(view.title)}</title><style>
*{box-sizing:border-box}body{margin:0;background:#f3f1ec;color:#263d34;font:16px/1.55 "Noto Sans CJK SC","Microsoft YaHei",sans-serif}
main{width:640px;padding:28px}header{display:flex;align-items:center;justify-content:space-between;color:#77847b;font-size:13px;letter-spacing:1px}.brand{display:flex;align-items:center;gap:8px}.mark{display:inline-grid;place-items:center;width:26px;height:26px;border-radius:8px;background:#315d49;color:white;font-weight:700;font-size:15px}
h1{font-size:29px;line-height:1.3;letter-spacing:-.5px;margin:20px 0 5px}.subtitle{font-size:14px;color:#758279;overflow-wrap:anywhere}.metrics{display:flex;gap:34px;margin:24px 0}.metric{display:flex;flex-direction:column}.metric b{font-size:29px;line-height:1.3;font-weight:600;font-variant-numeric:tabular-nums}.metric span{font-size:12px;color:#7c867e;margin-top:4px}
.list{background:#fffefb;border:1px solid #e2e6dd;border-radius:17px;padding:0 20px}.row{padding:19px 0}.row+.row{border-top:1px solid #edf0e9}.top{display:flex;align-items:start;justify-content:space-between;gap:16px}h2{font-size:18px;font-weight:600;line-height:1.45;margin:0;overflow-wrap:anywhere}.badge{flex-shrink:0;max-width:150px;border-radius:6px;background:#eef3ed;color:#486750;padding:3px 9px;font-size:12px;overflow-wrap:anywhere}.detail{font-size:13px;color:#7a847d;margin-top:5px;overflow-wrap:anywhere}.note{font-size:13px;color:#506956;margin-top:9px;font-variant-numeric:tabular-nums}.urgent .note{color:#b56738}.urgent .badge{background:#fbf0e3;color:#a36636}.empty{padding:40px 20px;text-align:center;color:#687e6a;font-size:16px}.warning{padding:12px 15px;border-radius:10px;background:#fbebd7;color:#915f30;font-size:13px;margin:12px 0;overflow-wrap:anywhere}footer{display:flex;justify-content:space-between;gap:12px;margin-top:20px;font-size:12px;color:#879086}
@media(max-width:640px){main{width:100%;padding:22px}.metrics{gap:25px}h1{font-size:26px}.list{padding:0 16px}}
</style></head><body><main id="query-card"><header><span class="brand"><span class="mark">学</span>学习通</span><span>${index + 1} / ${pages}</span></header><h1>${escape(view.title)}</h1><div class="subtitle">${escape(view.subtitle)}</div>
<div class="metrics">${view.metrics.map(metric => `<div class="metric"><b>${escape(metric.value)}</b><span>${escape(metric.label)}</span></div>`).join('')}</div>
${view.warnings.map(warning => `<div class="warning">${escape(warning)}</div>`).join('')}
<div class="list">${rows.length ? rows.map(row => `<article class="row ${row.tone ?? ''}"><div class="top"><h2>${escape(row.title)}</h2>${row.badge ? `<span class="badge">${escape(row.badge)}</span>` : ''}</div>${row.detail ? `<div class="detail">${escape(row.detail)}</div>` : ''}${row.note ? `<div class="note">${escape(row.note)}</div>` : ''}</article>`).join('') : `<div class="empty">${escape(view.empty)}</div>`}</div>
<footer><span>${view.updatedAt === null ? '尚无完整同步记录' : `${view.warnings.length ? '上次完整更新' : '更新于'} ${formatDate(view.updatedAt)}`}</span><span>${view.rows.length ? `${index * PAGE_SIZE + 1}–${index * PAGE_SIZE + rows.length} / ${view.rows.length}` : '学习通助手'}</span></footer></main></body></html>`;
  });
}

export async function renderQueryCardImages(puppeteer: ChaoxingMenuPuppeteerLike, view: ChaoxingQueryCard): Promise<Fragment> {
  const base = join(process.cwd(), '.runtime/tmp');
  await mkdir(base, { recursive: true });
  const directory = await mkdtemp(join(base, 'chaoxing-card-'));
  const images: ReturnType<typeof h.image>[] = [];
  try {
    const page = await puppeteer.page();
    try {
      await page.setViewport?.({ width: 640, height: 1200, deviceScaleFactor: 1.5 });
      for (const [index, html] of renderQueryCardHtml(view).entries()) {
        const file = join(directory, `${index}.html`);
        await writeFile(file, html, 'utf8');
        await page.goto(pathToFileURL(file).href, { waitUntil: 'networkidle0' });
        const box = await (await page.$('#query-card'))?.boundingBox();
        if (!box) throw new Error('学习通查询卡片渲染失败：卡片尺寸不可用。');
        const screenshot = await page.screenshot({ type: 'png', clip: { x: box.x, y: box.y, width: box.width, height: Math.ceil(box.height) } });
        images.push(h.image(Buffer.from(screenshot), 'image/png'));
      }
    } finally { await page.close(); }
    return images;
  } finally { await rm(directory, { recursive: true, force: true }); }
}
