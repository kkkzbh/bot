import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { h, type Fragment } from 'koishi';
import type { ChaoxingMenuPuppeteerLike } from './menu.js';
import { parseStudyProgress } from './study-runner.js';
import type { ChaoxingJob, ChaoxingJobStatus } from './types.js';

const statuses: Record<ChaoxingJobStatus, string> = {
  queued: '排队中', running: '进行中', waiting_input: '等待处理',
  succeeded: '执行结束', failed: '运行失败', cancelled: '已停止',
};
const taskNames: Record<string, string> = { video: '视频', document: '文档', read: '阅读', workid: '章节习题' };
const escape = (value: unknown) => String(value ?? '').replace(/[&<>"']/gu, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
const time = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
const date = (value: number) => new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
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

export function renderStudyProgressHtml(jobs: ChaoxingJob[], allJobs: ChaoxingJob[] = jobs): string {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>学习通 · 刷课进度</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f4f2ee;color:#222b29;font:16px/1.6 "Noto Sans CJK SC","Microsoft YaHei",sans-serif}
main{max-width:880px;margin:auto;padding:32px}header{display:flex;justify-content:space-between;align-items:baseline;border-bottom:2px solid #223c33;padding-bottom:15px}
header strong{font-size:24px}small,.muted{color:#67746e;font-size:14px}article{padding:28px 0;border-bottom:1px solid #cfd6d0}
.label{display:flex;justify-content:space-between;gap:16px;color:#637168;font-size:14px}.status{color:#14634d;font-weight:700}
.failed,.waiting_input{color:#aa4e20}h1{font-size:27px;line-height:1.45;margin:10px 0 20px;overflow-wrap:anywhere}h2{font-size:17px;margin:24px 0 8px}
.current{background:#e7eee8;padding:18px 20px;border-left:3px solid #21684f}.current strong{display:block;font-size:19px}.numbers{display:flex;justify-content:space-between;gap:15px;margin:10px 0}
.track{height:7px;background:#d6dfd8;border-radius:5px;overflow:hidden}.track div{height:100%;background:#28765b}
.metrics{display:flex;gap:38px;margin:22px 0}.metrics b{font-size:32px;line-height:1.2;display:block}.metrics span{font-size:14px;color:#67746e}
table{width:100%;border-collapse:collapse;text-align:left}th{font-size:13px;color:#67746e;font-weight:500}td,th{padding:10px 4px;border-bottom:1px solid #dce1db}td:nth-child(n+2),th:nth-child(n+2){text-align:right}
.note{font-size:14px;color:#67746e;margin-top:12px}.alert{background:#fbede1;border-left:3px solid #ba7137;padding:12px 16px;margin:16px 0;white-space:pre-wrap;overflow-wrap:anywhere}
.chapter{display:flex;justify-content:space-between;gap:20px;padding:7px 0;font-size:14px}.chapter span:first-child{overflow-wrap:anywhere}.chapter span:last-child{white-space:nowrap;color:#67746e}
footer{font-size:13px;color:#67746e;padding-top:20px}code{font:inherit;color:#21684f;overflow-wrap:anywhere}
@media(max-width:540px){main{padding:20px}h1{font-size:23px}header strong{font-size:20px}.metrics{gap:22px}.metrics b{font-size:27px}}
</style></head><body><main id="study-progress-card"><header><strong>学习通 / 刷课进度</strong><small>任务概览</small></header>
${jobs.length ? jobs.map(job => renderJob(job, allJobs)).join('') : '<article>当前没有刷课任务。<p class="note">发送 学习通刷课 &lt;课程&gt; 创建任务。</p></article>'}
<footer>按保存的进度生成 · 发送「学习通刷课进度」刷新</footer></main></body></html>`;
}

function renderJob(job: ChaoxingJob, allJobs: ChaoxingJob[]): string {
  const { progress: p, chapters, groups, total, passed, coverageComplete } = summarizeStudyJob(job);
  const currentVideo = p.currentTask === 'video' && p.currentVideoDuration !== undefined && p.currentVideoTime !== undefined;
  const exercises = groups.find(group => group.type === 'workid')!;
  const answer = allJobs.filter(item => item.type === 'answer' && item.courseId === job.courseId && item.classId === job.classId).sort((a, b) => b.updatedAt - a.updatedAt)[0];
  const recent = [...chapters].sort((a, b) => b.checkedAt - a.checkedAt).slice(0, 5);
  return `<article><div class="label"><span>任务 #${job.id}</span><span class="status ${job.status}">${statuses[job.status]}</span></div>
<h1>${escape(p.courseName)}</h1>
${p.phase === 'inventory' ? `<div class="current"><strong>${job.status === 'running' ? '正在读取课程任务点' : '课程任务点读取未完成'}</strong><small>已读取的统计会保留，读取完毕后继续刷课。</small></div>` : ''}
${p.phase !== 'inventory' && p.currentChapter && job.status !== 'succeeded' ? `<div class="current"><small>${job.status === 'running' ? '当前章节' : '保存的断点'} · ${escape(taskNames[p.currentTask ?? ''] ?? '章节检查')}</small><strong>${escape(p.currentChapter)}</strong>
${currentVideo ? `<div class="numbers"><span>视频已上报</span><b>${time(p.currentVideoTime!)} / ${time(p.currentVideoDuration!)}</b></div>${bar(p.currentVideoTime!, p.currentVideoDuration!)}` : ''}</div>` : ''}
${job.errorMessage ? `<div class="alert">${escape(job.errorMessage)}</div>` : ''}
<div class="metrics"><div><b>${passed} / ${total}</b><span>任务点 · 已完成 / 已读取总数</span></div><div><b>${chapters.length} / ${p.totalChapters ?? '—'}</b><span>已读取章节 / 全部章节</span></div></div>
${bar(passed, total)}
<p class="note">${coverageComplete ? '已读取全部章节；完成数量以任务卡的通过标记为准。' : '统计仅覆盖已读取章节；未读取或未开放的内容暂不计入，课程总完成率待确认。'}</p>
<table><thead><tr><th>任务类型</th><th>已完成</th><th>待完成</th><th>已读取总数</th></tr></thead><tbody>
${groups.map(group => `<tr><td>${taskNames[group.type] ?? '其他任务'}</td><td>${group.passed}</td><td>${group.total - group.passed}</td><td>${group.total}</td></tr>`).join('')}</tbody></table>
<p class="note">章节习题待完成 ${exercises.total - exercises.passed} 项。刷课任务会跳过习题，习题需单独处理。成绩与正确率尚未同步。</p>
${answer ? `<p class="note">最近答题任务 #${answer.id}：${statuses[answer.status]}（${date(answer.updatedAt)}）。习题完成数以章节读取时的记录为准。</p>` : ''}
${recent.length ? `<h2>最近更新的章节</h2>${recent.map(chapter => {
    const required = chapter.tasks.filter(task => task.required);
    return `<div class="chapter"><span>${chapter.index + 1}. ${escape(chapter.title)}</span><span>${chapter.availability === 'locked' ? '未开放' : chapter.availability === 'face' ? '需人脸验证' : `${required.filter(task => task.passed).length}/${required.length} 完成`}</span></div>`;
  }).join('')}` : ''}
${job.status === 'succeeded' ? '<div class="note">任务执行结束；待完成习题、未开放章节和其他未处理任务仍需检查。</div>' : ''}
<p class="note">进度更新时间：${date(job.updatedAt)}</p>
${['waiting_input', 'failed', 'cancelled'].includes(job.status) ? `<code>继续：学习通恢复刷课 ${job.id}</code>` : ['running', 'queued'].includes(job.status) ? '<code>停止：学习通停止刷课</code>' : ''}
</article>`;
}

export async function renderStudyProgressImage(puppeteer: ChaoxingMenuPuppeteerLike, jobs: ChaoxingJob[], allJobs: ChaoxingJob[]): Promise<Fragment> {
  const page = await puppeteer.page();
  let directory: string | undefined;
  try {
    directory = await mkdtemp(join(tmpdir(), 'qqbot-chaoxing-progress-'));
    const file = join(directory, 'progress.html');
    await writeFile(file, renderStudyProgressHtml(jobs, allJobs), 'utf8');
    await page.setViewport?.({ width: 880, height: 1200, deviceScaleFactor: 1.5 });
    await page.goto(pathToFileURL(file).href, { waitUntil: 'networkidle0' });
    const element = await page.$('#study-progress-card');
    const box = await element?.boundingBox();
    if (!box) throw new Error('学习通进度卡渲染失败：卡片尺寸不可用。');
    const screenshot = await page.screenshot({ type: 'png', clip: { x: 0, y: 0, width: 880, height: Math.ceil(box.height) } });
    return h.image(Buffer.from(screenshot), 'image/png');
  } finally {
    try { await page.close(); } finally { if (directory) await rm(directory, { recursive: true, force: true }); }
  }
}
