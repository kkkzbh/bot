/**
 * 评测快照的可视化报告：一个不依赖外部资源的 HTML 文件，用浏览器直接打开。
 *
 * 页面从上到下：
 * 1. 背景：这次评测看什么、什么时候、哪个提交、什么模型和人设；
 * 2. 总览：全部采样合计的每个指标，带含义和期望方向；
 * 3. 各场景：每个场景一行的指标表和场景检查；
 * 4. 检查项说明；
 * 5. 回复原文：每次采样的调用路径和对方收到的消息，默认折叠；
 * 6. 运行配置：上限、压缩、系统提示词全文和工具定义，默认折叠。
 *
 * 颜色只表示与理想值的距离：计数类指标达到理想值（越高越好的全部出现、越少越好的一次没有）
 * 为绿色，出现了但不到一半为橙色，过半为红色；平均值、比例和只观察的指标为灰色。
 */
import type { Better, Sample } from './harness.js';
import {
    METRICS,
    formatMetric,
    type CheckResult,
    type CommonMetrics,
    type MetricDefinition,
    type Snapshot,
} from './report.js';

/** 颜色等级。 */
type Tone = 'good' | 'warn' | 'bad' | 'neutral';

/** 期望方向的显示文本。 */
const BETTER_LABELS: Readonly<Record<Better, string>> = {
    higher: '越高越好',
    lower: '越低越好',
    none: '只观察',
};

/**
 * 生成快照的 HTML 报告。
 *
 * @param snapshot - 快照。
 * @returns 完整的 HTML 文本。
 */
export function renderHtml(snapshot: Snapshot): string {
    const date = localTime(snapshot.startedAt, snapshot.config.profile.timezone);
    return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(snapshot.name)} · ${esc(date)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${header(snapshot, date)}
${overview(snapshot)}
${scenarioTable(snapshot)}
${checkGlossary(snapshot)}
${transcripts(snapshot)}
${configuration(snapshot)}
<footer>由 <code>evals/framework</code> 从 <code>evals/results/snapshots/</code> 下的同名 <code>.json</code> 快照生成；重新生成：<code>pnpm core:eval render</code>。</footer>
</main>
</body>
</html>
`;
}

/**
 * 背景：评测名、目的和出处。
 *
 * @param snapshot - 快照。
 * @param date - 开始时间的显示文本。
 * @returns HTML 片段。
 */
function header(snapshot: Snapshot, date: string): string {
    const { code, config } = snapshot;
    const seconds = Math.round((snapshot.finishedAt - snapshot.startedAt) / 1000);
    const samples = Object.entries(snapshot.options)
        .map(([key, value]) => (key === 'samples' ? `每个场景 ${value} 次` : `${key}=${value}`))
        .join('，');
    const items: [string, string][] = [
        ['时间', `${esc(date)}（${esc(config.profile.timezone)}），用时 ${seconds} 秒`],
        [
            '代码',
            `<code>${esc(code.short)}</code> ${esc(code.subject)}<span class="sub">${esc(code.commit)}</span>`,
        ],
        [
            '模型',
            `${esc(config.model.name)}<span class="sub">${esc(config.model.baseUrl)}，超时 ${config.model.timeoutMs} 毫秒，${config.model.apiKeySet ? '带' : '不带'} API 密钥</span>`,
        ],
        [
            '人设',
            `${esc(config.profile.name)}，和 ${esc(config.person.name)} 说话<span class="sub">${esc(config.profile.path)}，persona sha256 <code>${esc(config.profile.personaSha256.slice(0, 12))}</code></span>`,
        ],
        [
            '采样',
            `${esc(samples)}，共 ${snapshot.total.samples} 次<span class="sub">Node.js ${esc(config.node)}</span>`,
        ],
    ];
    return `<header>
<p class="eyebrow">外循环模型评测</p>
<h1>${esc(snapshot.name)}</h1>
<p class="purpose">${esc(snapshot.purpose)}</p>
<dl class="meta">${items.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>
</header>`;
}

/**
 * 总览：全部采样合计的指标卡片。
 *
 * @param snapshot - 快照。
 * @returns HTML 片段。
 */
function overview(snapshot: Snapshot): string {
    const cards = METRICS.map((metric) => {
        const tone = metricTone(metric, snapshot.total);
        const fill = barFill(metric, snapshot.total);
        const value = formatMetric(metric, snapshot.total);
        const [main, rest] = value.includes('/') ? value.split('/') : [value, ''];
        return `<article class="card ${tone}">
<div class="card-head"><span class="label">${esc(metric.label)}</span><span class="dir">${BETTER_LABELS[metric.better]}</span></div>
<div class="value">${esc(main ?? '')}${rest ? `<span>/${esc(rest)}</span>` : ''}</div>
${fill === null ? '' : `<div class="bar"><i style="width:${Math.round(fill * 100)}%"></i></div>`}
<p class="meaning">${esc(metric.meaning)}</p>
</article>`;
    }).join('\n');
    return `<section>
<h2>总览</h2>
<p class="hint">全部 ${snapshot.total.samples} 次采样合计。绿色：达到理想值；橙色：出现了，但不到一半；红色：过半；灰色：平均值、比例或只观察的指标，不分好坏。</p>
<div class="cards">
${cards}
</div>
</section>`;
}

/**
 * 各场景的指标表。
 *
 * @param snapshot - 快照。
 * @returns HTML 片段。
 */
function scenarioTable(snapshot: Snapshot): string {
    const head = METRICS.map(
        (metric) =>
            `<th title="${esc(`${metric.meaning}（${BETTER_LABELS[metric.better]}）`)}">${esc(metric.label)}</th>`,
    ).join('');
    const cells = (metrics: CommonMetrics): string =>
        METRICS.map(
            (metric) =>
                `<td class="num ${metricTone(metric, metrics)}">${esc(formatMetric(metric, metrics))}</td>`,
        ).join('');
    const rows = snapshot.scenarios
        .map(
            (scenario) => `<tr>
<th scope="row"><span class="sid">${esc(scenario.id)}</span><span class="msg">「${esc(scenario.message)}」</span><span class="why">${esc(scenario.purpose)}</span></th>
${cells(scenario.metrics)}
<td class="checks">${scenario.checks.map((check) => checkPill(check, scenario.metrics.samples)).join('') || '<span class="muted">—</span>'}</td>
</tr>`,
        )
        .join('\n');
    return `<section>
<h2>各场景</h2>
<p class="hint">把鼠标移到表头上可以看到指标含义。场景检查是每个场景自己数的情况，说明见下一节。</p>
<div class="table-wrap">
<table>
<thead><tr><th>场景</th>${head}<th>场景检查</th></tr></thead>
<tbody>
${rows}
<tr class="total"><th scope="row">合计</th>${cells(snapshot.total)}<td></td></tr>
</tbody>
</table>
</div>
</section>`;
}

/**
 * 检查项说明：所有场景用到的检查项。同名检查在不同场景里方向可能不同（例如该不该调用
 * note_search），所以按名称、方向和说明去重，并列出用到它的场景。
 *
 * @param snapshot - 快照。
 * @returns HTML 片段；没有检查项时为空字符串。
 */
function checkGlossary(snapshot: Snapshot): string {
    const entries = new Map<string, { check: CheckResult; scenarios: string[] }>();
    for (const scenario of snapshot.scenarios) {
        for (const check of scenario.checks) {
            const key = `${check.name}\u0000${check.better}\u0000${check.meaning}`;
            const entry = entries.get(key) ?? { check, scenarios: [] };
            entry.scenarios.push(scenario.id);
            entries.set(key, entry);
        }
    }
    if (entries.size === 0) {
        return '';
    }
    const items = [...entries.values()]
        .map(
            ({ check, scenarios }) =>
                `<div><dt>${esc(check.name)}<span class="dir">${BETTER_LABELS[check.better]}</span></dt><dd>${esc(check.meaning)}<span class="sub">用于：${scenarios.map((id) => `<code>${esc(id)}</code>`).join('、')}</span></dd></div>`,
        )
        .join('');
    return `<section>
<h2>检查项说明</h2>
<dl class="glossary">${items}</dl>
</section>`;
}

/**
 * 回复原文：每个场景一个折叠块，列出每次采样。
 *
 * @param snapshot - 快照。
 * @returns HTML 片段。
 */
function transcripts(snapshot: Snapshot): string {
    const blocks = snapshot.scenarios
        .map(
            (scenario) => `<details>
<summary><span class="sid">${esc(scenario.id)}</span>「${esc(scenario.message)}」<span class="muted">${scenario.samples.length} 次</span></summary>
<ol class="samples">${scenario.samples.map(sampleItem).join('')}</ol>
</details>`,
        )
        .join('\n');
    return `<section>
<h2>回复原文</h2>
<p class="hint">每次采样一行：上面是每次模型调用请求的工具，下面是对方收到的消息。虚线框是模型写了但没发出的文字。</p>
${blocks}
</section>`;
}

/**
 * 一次采样的展示。
 *
 * @param sample - 采样。
 * @returns HTML 片段。
 */
function sampleItem(sample: Sample): string {
    const path = sample.path
        .map((step) => step.map((tool) => `<span class="chip">${esc(tool)}</span>`).join(''))
        .join('<span class="arrow">→</span>');
    const bubbles = sample.delivered.map((text) => `<p class="bubble">${esc(text)}</p>`).join('');
    const unsent = sample.unsent === null ? '' : `<p class="unsent">${esc(sample.unsent)}</p>`;
    const errors = [
        ...sample.tools.filter((use) => use.error).map((use) => `${use.name}：${use.error}`),
        ...(sample.error ? [`运行失败：${sample.error}`] : []),
    ]
        .map((text) => `<p class="error">${esc(text)}</p>`)
        .join('');
    return `<li><div class="path">${path}</div>${bubbles}${unsent}${errors}</li>`;
}

/**
 * 运行配置：上限、压缩、系统提示词全文和工具定义。
 *
 * @param snapshot - 快照。
 * @returns HTML 片段。
 */
function configuration(snapshot: Snapshot): string {
    const { config, prompt } = snapshot;
    const pairs = (values: Readonly<Record<string, number>>): string =>
        Object.entries(values)
            .map(([key, value]) => `<code>${esc(key)}</code> ${value}`)
            .join('，');
    const sections = (prompt?.sections ?? [])
        .map(
            (section) => `<details class="inner">
<summary>${esc(section.name)}<span class="muted">${section.text.length} 字</span></summary>
<pre>${esc(section.text)}</pre>
</details>`,
        )
        .join('\n');
    return `<section>
<h2>运行配置</h2>
<details>
<summary>上限、压缩、系统提示词和工具定义</summary>
<dl class="glossary">
<div><dt>上限</dt><dd>${pairs(config.limits)}</dd></div>
<div><dt>压缩</dt><dd>${pairs(config.compaction)}</dd></div>
</dl>
<h3>系统提示词</h3>
${sections || '<p class="muted">没有记录。</p>'}
<h3>工具定义</h3>
<pre>${esc(JSON.stringify(prompt?.tools ?? [], null, 2))}</pre>
</details>
</section>`;
}

/**
 * 场景检查的标签。
 *
 * @param check - 检查项结果。
 * @param samples - 采样次数。
 * @returns HTML 片段。
 */
function checkPill(check: CheckResult, samples: number): string {
    return `<span class="pill ${countTone(check.better, check.count, samples)}" title="${esc(check.meaning)}">${esc(check.name)} <b>${check.count}/${samples}</b></span>`;
}

/**
 * 一个指标的颜色等级。
 *
 * @param metric - 指标定义。
 * @param metrics - 指标值。
 * @returns 计数类按 {@link countTone} 判断，其余为 `neutral`。
 */
function metricTone(metric: MetricDefinition, metrics: CommonMetrics): Tone {
    const value = metrics[metric.key];
    if (metric.kind !== 'count' || value === null) {
        return 'neutral';
    }
    return countTone(metric.better, value, metrics.samples);
}

/**
 * 计数类指标的颜色等级。
 *
 * @param better - 期望方向。
 * @param count - 出现次数。
 * @param samples - 采样次数。
 * @returns 达到理想值为 `good`；偏离不到一半为 `warn`；过半为 `bad`；只观察为 `neutral`。
 */
function countTone(better: Better, count: number, samples: number): Tone {
    if (better === 'none' || samples === 0) {
        return 'neutral';
    }
    const miss = better === 'higher' ? samples - count : count;
    if (miss === 0) {
        return 'good';
    }
    return miss * 2 < samples ? 'warn' : 'bad';
}

/**
 * 进度条的填充比例。
 *
 * @param metric - 指标定义。
 * @param metrics - 指标值。
 * @returns 0 到 1；平均值类或没有数据时为 null。
 */
function barFill(metric: MetricDefinition, metrics: CommonMetrics): number | null {
    const value = metrics[metric.key];
    if (value === null || metric.kind === 'average') {
        return null;
    }
    if (metric.kind === 'ratio') {
        return value;
    }
    return metrics.samples === 0 ? 0 : value / metrics.samples;
}

/**
 * 时间的显示文本。
 *
 * @param ms - 时间（毫秒）。
 * @param timezone - IANA 时区。
 * @returns 例如 `2026/10/23 16:43`。
 */
function localTime(ms: number, timezone: string): string {
    return new Date(ms).toLocaleString('zh-CN', {
        timeZone: timezone,
        hour12: false,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
    });
}

/**
 * 转义 HTML 特殊字符。
 *
 * @param text - 原文。
 * @returns 可以放进 HTML 文本或属性的字符串。
 */
function esc(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/** 页面样式：浅色为主，跟随系统切换深色。 */
const STYLE = `
:root {
    color-scheme: light;
    --bg: #f7f6f3; --surface: #ffffff; --surface-2: #f1efea; --text: #1f1e1c; --muted: #6f6b64;
    --border: #e3e0d9; --accent: #c4673f;
    --good: #2f7d4f; --good-bg: #e6f2ea; --warn: #a76410; --warn-bg: #fbf0dc;
    --bad: #b3372b; --bad-bg: #f9e3e0; --neutral: #5e5a53; --neutral-bg: #efede8;
    --bubble: #ffffff;
}
@media (prefers-color-scheme: dark) {
    :root {
        color-scheme: dark;
        --bg: #1b1a18; --surface: #242320; --surface-2: #2c2a27; --text: #ecebe7; --muted: #a29e96;
        --border: #3a3834; --accent: #e08a62;
        --good: #6cc48f; --good-bg: #1f3327; --warn: #e3a64f; --warn-bg: #3a2c16;
        --bad: #ef7d6f; --bad-bg: #3d211d; --neutral: #b4b0a8; --neutral-bg: #2f2d29;
        --bubble: #2f2d29;
    }
}
* { box-sizing: border-box; }
body {
    margin: 0; background: var(--bg); color: var(--text);
    font: 15px/1.6 system-ui, -apple-system, "PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif;
}
main { max-width: 1180px; margin: 0 auto; padding: 40px 20px 64px; }
code, pre { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-size: 0.88em; }
h1 { font-size: 30px; margin: 4px 0 8px; letter-spacing: -0.01em; }
h2 { font-size: 19px; margin: 0 0 6px; }
h3 { font-size: 15px; margin: 20px 0 8px; }
section { margin-top: 40px; }
.eyebrow { margin: 0; color: var(--accent); font-size: 13px; font-weight: 600; letter-spacing: 0.04em; }
.purpose { margin: 0 0 20px; max-width: 70ch; color: var(--text); }
.hint { margin: 0 0 14px; color: var(--muted); font-size: 13px; }
.muted { color: var(--muted); font-weight: normal; margin-left: 8px; font-size: 13px; }
.sub { display: block; color: var(--muted); font-size: 12.5px; overflow-wrap: anywhere; }
.meta {
    display: flex; flex-wrap: wrap; gap: 1px; margin: 0;
    background: var(--border); border: 1px solid var(--border); border-radius: 12px; overflow: hidden;
}
.meta div { flex: 1 1 210px; background: var(--surface); padding: 12px 14px; }
.meta dt { color: var(--muted); font-size: 12px; }
.meta dd { margin: 2px 0 0; }
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 12px; }
.card {
    background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 14px 16px;
    border-top: 3px solid var(--tone);
}
.card-head { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
.label { font-weight: 600; }
.dir {
    font-size: 11.5px; color: var(--muted); border: 1px solid var(--border); border-radius: 999px;
    padding: 0 8px; white-space: nowrap; margin-left: 8px; font-weight: normal;
}
.value { font-size: 30px; font-weight: 650; color: var(--tone); margin: 4px 0 6px; font-variant-numeric: tabular-nums; }
.value span { font-size: 16px; color: var(--muted); font-weight: 500; }
.bar { height: 6px; border-radius: 999px; background: var(--surface-2); overflow: hidden; margin-bottom: 10px; }
.bar i { display: block; height: 100%; background: var(--tone); border-radius: 999px; }
.meaning { margin: 0; color: var(--muted); font-size: 13px; }
.good { --tone: var(--good); --tone-bg: var(--good-bg); }
.warn { --tone: var(--warn); --tone-bg: var(--warn-bg); }
.bad { --tone: var(--bad); --tone-bg: var(--bad-bg); }
.neutral { --tone: var(--neutral); --tone-bg: var(--neutral-bg); }
.table-wrap { overflow-x: auto; border: 1px solid var(--border); border-radius: 12px; background: var(--surface); }
table { border-collapse: collapse; width: 100%; font-size: 13.5px; }
th, td { padding: 10px 12px; border-bottom: 1px solid var(--border); text-align: left; vertical-align: top; }
thead th {
    font-size: 12px; color: var(--muted); font-weight: 600; cursor: help; vertical-align: bottom;
    background: var(--surface-2); line-height: 1.35;
}
thead th:not(:first-child):not(:last-child) { max-width: 5.5em; padding: 10px 8px; }
tbody th { font-weight: normal; min-width: 200px; }
tr:last-child th, tr:last-child td { border-bottom: none; }
td.num {
    white-space: nowrap; font-variant-numeric: tabular-nums; color: var(--tone); font-weight: 600;
    padding: 10px 8px;
}
td.num.neutral { color: var(--text); font-weight: normal; }
td.num.good, td.num.warn, td.num.bad { background: var(--tone-bg); }
tr.total th, tr.total td { border-top: 2px solid var(--border); font-weight: 650; }
.sid { font-family: ui-monospace, Menlo, monospace; font-size: 12px; color: var(--accent); }
.msg { display: block; font-weight: 600; }
.why { display: block; color: var(--muted); font-size: 12.5px; }
.pill {
    display: inline-block; margin: 0 6px 6px 0; padding: 2px 10px; border-radius: 999px; font-size: 12.5px;
    background: var(--tone-bg); color: var(--tone); cursor: help;
}
td.checks { min-width: 200px; }
.glossary { margin: 0; display: grid; gap: 8px; }
.glossary div { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 10px 14px; }
.glossary dt { font-weight: 600; }
.glossary dd { margin: 2px 0 0; color: var(--muted); font-size: 13.5px; }
details { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; margin-bottom: 8px; }
details > summary { cursor: pointer; padding: 12px 16px; font-weight: 600; }
details[open] > summary { border-bottom: 1px solid var(--border); }
details > :not(summary) { margin-left: 16px; margin-right: 16px; }
details.inner { background: var(--surface-2); }
.samples { padding: 8px 0 8px 22px; margin-top: 0; }
.samples li { padding: 10px 0; border-bottom: 1px dashed var(--border); }
.samples li:last-child { border-bottom: none; }
.path { margin-bottom: 6px; }
.chip {
    display: inline-block; font-family: ui-monospace, Menlo, monospace; font-size: 12px; padding: 1px 8px;
    border-radius: 6px; background: var(--surface-2); border: 1px solid var(--border); margin-right: 4px;
}
.arrow { color: var(--muted); margin: 0 6px 0 2px; }
.bubble {
    display: table; margin: 4px 0; padding: 6px 12px; background: var(--bubble); border: 1px solid var(--border);
    border-radius: 14px 14px 14px 4px; max-width: 100%; white-space: pre-wrap; word-break: break-word;
}
.unsent {
    margin: 4px 0; padding: 6px 12px; border: 1px dashed var(--warn); border-radius: 10px; color: var(--muted);
    white-space: pre-wrap; word-break: break-word;
}
.unsent::before { content: "未发出 · "; color: var(--warn); font-weight: 600; }
.error {
    margin: 4px 0; padding: 6px 12px; border-radius: 10px; background: var(--bad-bg); color: var(--bad);
    font-size: 13px; white-space: pre-wrap; word-break: break-word;
}
pre {
    white-space: pre-wrap; word-break: break-word; background: var(--surface-2); padding: 12px 14px;
    border-radius: 10px; border: 1px solid var(--border); max-height: 480px; overflow: auto;
}
footer { margin-top: 48px; color: var(--muted); font-size: 12.5px; }
@media (max-width: 640px) {
    main { padding: 24px 16px 48px; }
    h1 { font-size: 24px; }
    .value { font-size: 26px; }
}
`;
