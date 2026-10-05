import type { NativeFeatureReply } from '../../types/native-feature-chat.js';
import { featureReply, featureViewText } from '../../shared/feature-reply.js';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { h } from 'koishi';
import type { ChaoxingMenuPuppeteerLike } from './menu.js';
import { parseStudyProgress } from './study-runner.js';
import type { ChaoxingJob, ChaoxingJobStatus } from './types.js';

const statuses: Record<ChaoxingJobStatus, string> = {
  queued: '排队中', running: '进行中', waiting_input: '等待处理',
  succeeded: '执行结束', failed: '运行失败', cancelled: '已停止', deleted: '已删除',
};
const taskNames: Record<string, string> = { video: '视频', document: '文档', read: '阅读', workid: '章节习题' };
const escape = (value: unknown) => String(value ?? '').replace(/[&<>"']/gu, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
const time = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
const date = (value: number) => new Date(value).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false, hour: '2-digit', minute: '2-digit' });
const bar = (done: number, total: number) => `<div class="track"><div style="width:${total > 0 ? Math.min(100, Math.max(0, done / total * 100)) : 0}%"></div></div>`;

export function summarizeStudyJob(job: ChaoxingJob) {
  const progress = parseStudyProgress(job.progressJson, job.courseQuery || '待识别课程');
  const chapters = progress.chapters ?? [];
  const tasks = chapters.flatMap(chapter => chapter.tasks).filter(task => task.required);
  const groups = ['video', 'document', 'read', 'workid', 'other'].map(type => {
    const items = tasks.filter(task => type === 'other' ? !Object.hasOwn(taskNames, task.type) : task.type === type);
    return { type, total: items.length, passed: items.filter(task => task.passed).length };
  });
  return { progress, chapters, groups, total: tasks.length, passed: tasks.filter(task => task.passed).length,
    coverageComplete: progress.totalChapters !== undefined && chapters.length === progress.totalChapters && chapters.every(chapter => chapter.availability === 'open') };
}

export function renderStudyProgressHtml(jobs: ChaoxingJob[]): string {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>学习通 · 刷课进度</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f4f2ee;color:#23372e;font:16px/1.5 "Noto Sans CJK SC","Microsoft YaHei",sans-serif}
main{max-width:640px;margin:auto;padding:22px 26px}header{display:flex;justify-content:space-between;color:#6b766e;font-size:13px}
article{padding:16px 0}article+article{border-top:1px solid #d5ded7}.label{display:flex;justify-content:space-between;font-size:14px;gap:12px}
.status{color:#21684f;font-weight:700}.failed,.waiting_input{color:#a65b29}h1{font-size:23px;line-height:1.4;margin:8px 0 16px;overflow-wrap:anywhere}
.metrics{display:flex;gap:32px;margin:12px 0}.metric{display:flex;gap:10px;align-items:baseline}.metric span{color:#6b766e;font-size:14px}.metric b{font-size:23px}
.current{margin-top:16px;font-size:14px}.current strong{font-weight:500;overflow-wrap:anywhere}.numbers{display:flex;justify-content:space-between;gap:12px;margin-bottom:8px;color:#627368}
.track{height:5px;background:#d7e0d9;border-radius:4px;overflow:hidden}.track div{height:100%;background:#28765b}
.note{font-size:13px;color:#7a7966;margin-top:8px}.alert{font-size:14px;color:#934d24;border-left:3px solid #b77840;padding:8px 12px;margin-top:14px;white-space:pre-wrap;overflow-wrap:anywhere}
@media(max-width:440px){main{padding:18px}h1{font-size:21px}.metrics{gap:22px}.metric{gap:7px}.metric b{font-size:21px}}
</style></head><body><main id="study-progress-card"><header><span>学习通 · 刷课进度</span><span>${jobs.length ? date(Math.max(...jobs.map(job => job.updatedAt))) : ''}</span></header>
${jobs.length ? jobs.map(renderJob).join('') : '<article>当前没有刷课任务。</article>'}
</main></body></html>`;
}

function renderJob(job: ChaoxingJob): string {
  const { progress: p, chapters, groups, total, passed, coverageComplete } = summarizeStudyJob(job);
  const exercises = groups.find(group => group.type === 'workid')!;
  const hasInventory = chapters.length > 0;
  const video = p.currentTask === 'video' && p.currentVideoDuration !== undefined && p.currentVideoTime !== undefined;
  return `<article><div class="label"><span>#${job.id}</span><span class="status ${job.status}">${statuses[job.status]}</span></div>
<h1>${escape(p.courseName)}</h1>
<div class="metrics"><div class="metric"><span>任务点</span><b>${hasInventory ? passed + ' / ' + total : '—'}</b></div><div class="metric"><span>习题</span><b>${hasInventory ? exercises.passed + ' / ' + exercises.total : '—'}</b></div></div>
${hasInventory ? bar(passed, total) : ''}
${!coverageComplete ? `<div class="note">统计未完整 · 已读取 ${chapters.length}/${p.totalChapters ?? '—'} 章</div>` : ''}
${p.phase === 'inventory' ? `<div class="current"><strong>${job.status === 'running' ? '正在读取课程任务点' : '课程任务点读取未完成'}</strong></div>` : p.currentChapter && job.status !== 'succeeded' ? `<div class="current"><div class="numbers"><strong>${escape(p.currentChapter)}</strong></div>${video ? `<div class="numbers"><span>视频已上报</span><span>${time(p.currentVideoTime!)} / ${time(p.currentVideoDuration!)}</span></div>${bar(p.currentVideoTime!, p.currentVideoDuration!)}` : ''}</div>` : ''}
${job.errorMessage ? `<div class="alert">${escape(job.errorMessage)}</div>` : ''}
</article>`;
}

export async function renderStudyProgressImage(puppeteer: ChaoxingMenuPuppeteerLike, jobs: ChaoxingJob[]): Promise<NativeFeatureReply> {
  const page = await puppeteer.page();
  let directory: string | undefined;
  try {
    directory = await mkdtemp(join(tmpdir(), 'qqbot-chaoxing-progress-'));
    const file = join(directory, 'progress.html');
    await writeFile(file, renderStudyProgressHtml(jobs), 'utf8');
    await page.setViewport?.({ width: 640, height: 1200, deviceScaleFactor: 1.5 });
    await page.goto(pathToFileURL(file).href, { waitUntil: 'networkidle0' });
    const element = await page.$('#study-progress-card');
    const box = await element?.boundingBox();
    if (!box) throw new Error('学习通进度卡渲染失败：卡片尺寸不可用。');
    const screenshot = await page.screenshot({ type: 'png', clip: { x: 0, y: 0, width: 640, height: Math.ceil(box.height) } });
    return featureReply(h.image(Buffer.from(screenshot), 'image/png'), studyProgressContext(jobs));
  } finally {
    try { await page.close(); } finally { if (directory) await rm(directory, { recursive: true, force: true }); }
  }
}

export function studyProgressContext(jobs: ChaoxingJob[]): string {
  return featureViewText('学习通刷课进度', jobs.map(job => {
    const { progress: p, chapters, groups, total, passed, coverageComplete } = summarizeStudyJob(job);
    const exercises = groups.find(group => group.type === 'workid')!;
    const video = p.currentTask === 'video' && p.currentVideoDuration !== undefined && p.currentVideoTime !== undefined;
    return {
      任务号: job.id, 课程: p.courseName, 状态: statuses[job.status], 更新时间: date(job.updatedAt),
      任务点: chapters.length ? `${passed}/${total}` : '—', 习题: chapters.length ? `${exercises.passed}/${exercises.total}` : '—',
      ...(!coverageComplete ? { 统计范围: `已读取 ${chapters.length}/${p.totalChapters ?? '—'} 章，统计未完整` } : {}),
      ...(p.phase === 'inventory' ? { 当前: job.status === 'running' ? '正在读取课程任务点' : '课程任务点读取未完成' }
        : p.currentChapter && job.status !== 'succeeded' ? { 当前章节: p.currentChapter, ...(video ? { 视频已上报: `${time(p.currentVideoTime!)}/${time(p.currentVideoDuration!)}` } : {}) } : {}),
      ...(job.errorMessage ? { 原因: job.errorMessage } : {}),
    };
  }));
}
