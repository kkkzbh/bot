/**
 * 评测结果的统计与快照。
 *
 * 每次运行先整理成一份快照数据（{@link Snapshot}，纯 JSON），再从它生成三个同名文件：
 * - `evals/results/snapshots/<评测名>/*.json`：完整记录，包括代码版本、运行配置、交给模型的
 *   系统提示词和工具定义、每次采样；
 * - `evals/results/snapshots/<评测名>/*.md`：出处、汇总表和回复原文，便于在评审中引用；
 * - `evals/results/html/<评测名>/*.html`：可视化报告，带指标说明，直接用浏览器打开（见
 *   `report-html.ts`）。
 *
 * `.md` 和 `.html` 都只从 `.json` 生成，报告的样式改了以后可以用 `pnpm core:eval render`
 * 重新生成旧快照的报告。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import type { Better, PromptRecord, Sample, Scenario } from './harness.js';
import type { CodeVersion, RunConfig } from './provenance.js';
import { renderHtml } from './report-html.js';

/** 一个场景的全部采样。 */
export interface ScenarioResult {
    /** 场景。 */
    readonly scenario: Scenario;
    /** 采样，顺序即执行顺序。 */
    readonly samples: readonly Sample[];
}

/** 一次评测运行的全部结果，保存前的形式。 */
export interface EvalResult {
    /** 评测名，也是快照目录名。 */
    readonly name: string;
    /** 这个评测看什么。 */
    readonly purpose: string;
    /** 评测时的代码版本。 */
    readonly code: CodeVersion;
    /** 评测时的运行配置：模型、上限、人设等。 */
    readonly config: RunConfig;
    /** 开始时间（毫秒）。 */
    readonly startedAt: number;
    /** 结束时间（毫秒）。 */
    readonly finishedAt: number;
    /** 运行参数，例如每个场景的采样次数。 */
    readonly options: Readonly<Record<string, number>>;
    /** 实际交给模型的提示词，取第一次采样的记录。 */
    readonly prompt: PromptRecord | null;
    /** 各场景的结果。 */
    readonly scenarios: readonly ScenarioResult[];
}

/** 一组采样的通用指标：计数项是出现次数，其余是平均值或比例。 */
export interface CommonMetrics {
    /** 采样次数。 */
    readonly samples: number;
    /** 对方至少收到一条消息的次数。 */
    readonly replied: number;
    /** 运行留下了没有经过 `send` 的文字的次数。 */
    readonly unsent: number;
    /** 第一次成功的 `send` 设置了 `end_turn: true` 的次数。 */
    readonly endTurn: number;
    /** 有 `send` 漏填 `end_turn`、参数校验失败的次数。 */
    readonly missingEndTurn: number;
    /** 没看到查找结果就结束本轮的次数。 */
    readonly endedBeforeLookup: number;
    /** 运行失败的次数。 */
    readonly failed: number;
    /** 平均每次运行的模型调用次数。 */
    readonly modelCalls: number;
    /** 平均每次成功的 `send` 带几条消息；没有成功的 `send` 时为 null。 */
    readonly messagesPerSend: number | null;
    /** 第一次模型调用的缓存命中率（命中 tokens / 输入 tokens）；提供方没有报告时为 null。 */
    readonly cacheHit: number | null;
}

/** 一个通用指标的定义：报告里的名称、含义和期望方向。 */
export interface MetricDefinition {
    /** 对应 {@link CommonMetrics} 的字段。 */
    readonly key: Exclude<keyof CommonMetrics, 'samples'>;
    /** 显示名称。 */
    readonly label: string;
    /** 含义，显示在报告里。 */
    readonly meaning: string;
    /** 期望方向。 */
    readonly better: Better;
    /** 显示方式：`count` 是“出现次数/采样次数”，`average` 是平均值，`ratio` 是百分比。 */
    readonly kind: 'count' | 'average' | 'ratio';
}

/** 全部通用指标，顺序即报告中的顺序。 */
export const METRICS: readonly MetricDefinition[] = [
    {
        key: 'replied',
        label: '收到回复',
        meaning: '对方至少收到一条消息。没收到，就是这一轮对方什么也没看到。',
        better: 'higher',
        kind: 'count',
    },
    {
        key: 'unsent',
        label: '未发出的文字',
        meaning: '模型最后写了文字却没有调用 send。对外说话只能用 send，这段文字对方看不到。',
        better: 'lower',
        kind: 'count',
    },
    {
        key: 'endTurn',
        label: '说完即结束',
        meaning:
            '第一次成功的 send 设置了 end_turn: true，发完就结束本轮。没设置时，还要再调用一次模型才结束。',
        better: 'higher',
        kind: 'count',
    },
    {
        key: 'missingEndTurn',
        label: '漏填 end_turn',
        meaning: 'send 没有填写必填的 end_turn，参数校验失败，模型看到错误后重发，多一次调用。',
        better: 'lower',
        kind: 'count',
    },
    {
        key: 'endedBeforeLookup',
        label: '查找前结束',
        meaning: '同一步里既调用 note_search、又用 send 结束本轮：还没看到查找结果就把话说完了。',
        better: 'lower',
        kind: 'count',
    },
    {
        key: 'failed',
        label: '运行失败',
        meaning: '运行因模型调用失败、超过步数或 token 上限而失败。',
        better: 'lower',
        kind: 'count',
    },
    {
        key: 'modelCalls',
        label: '模型调用',
        meaning: '平均每次运行调用模型的次数。直接回复并结束是 1 次；先用工具再回复是 2 次。',
        better: 'none',
        kind: 'average',
    },
    {
        key: 'messagesPerSend',
        label: '每次 send 条数',
        meaning: '平均每次成功的 send 带几条消息，即一轮分几条说。',
        better: 'none',
        kind: 'average',
    },
    {
        key: 'cacheHit',
        label: '首次缓存命中',
        meaning:
            '每次运行第一次模型调用中，命中提示词缓存的输入所占比例。全新对话只有系统提示词能命中；连续对话中越高，说明前缀越稳定。',
        better: 'higher',
        kind: 'ratio',
    },
];

/** 快照里的一个检查项：定义加上出现次数。 */
export interface CheckResult {
    /** 显示名称。 */
    readonly name: string;
    /** 含义。 */
    readonly meaning: string;
    /** 期望方向。 */
    readonly better: Better;
    /** 出现次数。 */
    readonly count: number;
}

/** 快照里的一个场景。 */
export interface ScenarioSnapshot {
    /** 场景编号。 */
    readonly id: string;
    /** 场景看什么。 */
    readonly purpose: string;
    /** 对方发来的消息。 */
    readonly message: string;
    /** 通用指标。 */
    readonly metrics: CommonMetrics;
    /** 场景自己的检查项。 */
    readonly checks: readonly CheckResult[];
    /** 每次采样。 */
    readonly samples: readonly Sample[];
}

/** 快照：一次评测运行的完整记录，保存为 `.json`，报告都由它生成。 */
export interface Snapshot extends Omit<EvalResult, 'scenarios'> {
    /** 全部场景合计的通用指标。 */
    readonly total: CommonMetrics;
    /** 各场景。 */
    readonly scenarios: readonly ScenarioSnapshot[];
}

/** 快照目录：`.json` 和 `.md`。 */
export const SNAPSHOTS_DIR = resolve('evals/results/snapshots');

/** 可视化报告目录：`.html`。 */
const HTML_DIR = resolve('evals/results/html');

/**
 * 计算一组采样的通用指标。
 *
 * @param samples - 采样。
 * @returns 通用指标。
 */
export function commonMetrics(samples: readonly Sample[]): CommonMetrics {
    const count = (predicate: (sample: Sample) => boolean): number =>
        samples.filter(predicate).length;
    const okSends = samples.flatMap((sample) => sample.sends.filter((send) => !send.error));
    const cached = samples.flatMap((sample) =>
        sample.firstCall?.cached === null || !sample.firstCall ? [] : [sample.firstCall],
    );
    return {
        samples: samples.length,
        replied: count((sample) => sample.delivered.length > 0),
        unsent: count((sample) => sample.unsent !== null),
        endTurn: count((sample) => sample.sends.find((send) => !send.error)?.endTurn === true),
        missingEndTurn: count((sample) => sample.sends.some((send) => send.endTurn === 'missing')),
        endedBeforeLookup: count((sample) => sample.endedBeforeLookup),
        failed: count((sample) => sample.status === 'failed'),
        modelCalls: average(samples.map((sample) => sample.modelCalls)) ?? 0,
        messagesPerSend: average(
            okSends.map((send) => (Array.isArray(send.messages) ? send.messages.length : 0)),
        ),
        cacheHit:
            cached.length === 0
                ? null
                : cached.reduce((sum, call) => sum + (call.cached ?? 0), 0) /
                  cached.reduce((sum, call) => sum + call.tokensIn, 0),
    };
}

/**
 * 把评测结果整理成快照数据：算出各场景和合计的指标，检查项换成定义加次数。
 *
 * @param result - 评测结果。
 * @returns 快照。
 */
export function toSnapshot(result: EvalResult): Snapshot {
    return {
        ...result,
        total: commonMetrics(result.scenarios.flatMap(({ samples }) => samples)),
        scenarios: result.scenarios.map(({ scenario, samples }) => ({
            id: scenario.id,
            purpose: scenario.purpose,
            message: scenario.message,
            metrics: commonMetrics(samples),
            checks: (scenario.checks ?? []).map((check) => ({
                name: check.name,
                meaning: check.meaning,
                better: check.better,
                count: samples.filter(check.test).length,
            })),
            samples,
        })),
    };
}

/**
 * 在终端打印汇总表。
 *
 * @param snapshot - 快照。
 */
export function printSummary(snapshot: Snapshot): void {
    console.log(`\n${snapshot.name}：${snapshot.purpose}\n`);
    console.log(summaryTable(snapshot));
}

/**
 * 把快照写到 `evals/results/` 下，文件名是本机时间、短提交号和模型名。
 *
 * @param snapshot - 快照，代码版本必须没有未提交的修改。
 * @returns 写出的 `.html` 文件路径（相对仓库根目录）。
 * @throws 代码版本有未提交的修改时抛出：快照必须能对应到一个提交。
 */
export function saveSnapshot(snapshot: Snapshot): string {
    if (snapshot.code.uncommitted.length > 0) {
        throw new Error('有未提交的修改，不能保存快照。');
    }
    const dir = join(SNAPSHOTS_DIR, snapshot.name);
    mkdirSync(dir, { recursive: true });
    const model = snapshot.config.model.name.replace(/[^\w.-]+/g, '_');
    const base = join(dir, `${fileStamp(snapshot.startedAt)}-${snapshot.code.short}-${model}`);
    writeFileSync(`${base}.json`, `${JSON.stringify(snapshot, null, 2)}\n`);
    return writeReports(base, snapshot);
}

/**
 * 从已保存的 `.json` 重新生成同名的 `.md` 和 `.html`。
 *
 * @param jsonPath - 快照的 `.json` 路径。
 * @returns 写出的 `.html` 文件路径（相对仓库根目录）。
 */
export function rerender(jsonPath: string): string {
    const raw = JSON.parse(readFileSync(jsonPath, 'utf8')) as Snapshot;
    // 2026-10-23 之前的快照：检查项只有“名称 → 次数”，也没有合计。
    const scenarios = raw.scenarios.map((scenario) => ({
        ...scenario,
        checks: Array.isArray(scenario.checks)
            ? scenario.checks
            : Object.entries(scenario.checks as unknown as Record<string, number>).map(
                  ([name, count]) => ({
                      name,
                      meaning: '（旧快照没有记录说明）',
                      better: 'none' as const,
                      count,
                  }),
              ),
    }));
    const snapshot: Snapshot = {
        ...raw,
        scenarios,
        total: raw.total ?? commonMetrics(scenarios.flatMap((scenario) => scenario.samples)),
    };
    return writeReports(resolve(jsonPath).replace(/\.json$/, ''), snapshot);
}

/**
 * 一个指标值的显示文本。
 *
 * @param metric - 指标定义。
 * @param metrics - 一组采样的指标。
 * @returns 例如 `5/6`、`1.3`、`78%`；没有数据时为 `—`。
 */
export function formatMetric(metric: MetricDefinition, metrics: CommonMetrics): string {
    const value = metrics[metric.key];
    if (value === null) {
        return '—';
    }
    if (metric.kind === 'count') {
        return `${value}/${metrics.samples}`;
    }
    return metric.kind === 'ratio' ? `${Math.round(value * 100)}%` : value.toFixed(1);
}

/**
 * 写出快照的 `.md`（与 `.json` 放在一起）和 `.html`（放在 `evals/results/html/<评测名>/`）。
 *
 * @param base - 快照不带扩展名的文件路径。
 * @param snapshot - 快照。
 * @returns `.html` 文件路径（相对仓库根目录）。
 */
function writeReports(base: string, snapshot: Snapshot): string {
    writeFileSync(`${base}.md`, markdown(snapshot));
    const htmlDir = join(HTML_DIR, snapshot.name);
    mkdirSync(htmlDir, { recursive: true });
    const html = join(htmlDir, `${basename(base)}.html`);
    writeFileSync(html, renderHtml(snapshot));
    return relative(process.cwd(), html);
}

/**
 * 汇总表：每个场景一行，最后一行是全部场景合计。
 *
 * @param snapshot - 快照。
 * @returns Markdown 表格。
 */
function summaryTable(snapshot: Snapshot): string {
    const header = [
        `| 场景 | ${METRICS.map((metric) => metric.label).join(' | ')} | 场景检查 |`,
        `| --- | ${METRICS.map(() => '---').join(' | ')} | --- |`,
    ];
    const row = (label: string, metrics: CommonMetrics, checks: string): string =>
        `| ${[label, ...METRICS.map((metric) => formatMetric(metric, metrics)), checks || '—'].join(' | ')} |`;
    const rows = snapshot.scenarios.map((scenario) =>
        row(
            `${scenario.id}「${scenario.message}」`,
            scenario.metrics,
            scenario.checks
                .map((check) => `${check.name} ${check.count}/${scenario.metrics.samples}`)
                .join('；'),
        ),
    );
    return [...header, ...rows, row('合计', snapshot.total, '')].join('\n');
}

/**
 * 快照的 Markdown 版本：出处与配置、汇总表和每次采样的原文。
 *
 * @param snapshot - 快照。
 * @returns Markdown 文本。
 */
function markdown(snapshot: Snapshot): string {
    const { code, config } = snapshot;
    const list = (values: Readonly<Record<string, number>>): string =>
        Object.entries(values)
            .map(([key, value]) => `${key}=${value}`)
            .join('，');
    const lines = [
        `# ${snapshot.name}`,
        '',
        snapshot.purpose,
        '',
        `- 时间：${new Date(snapshot.startedAt).toISOString()}，用时 ${Math.round((snapshot.finishedAt - snapshot.startedAt) / 1000)} 秒`,
        `- 代码：\`${code.commit}\`（${code.subject}，${code.committedAt}）`,
        `- 模型：${config.model.name}，${config.model.baseUrl}，超时 ${config.model.timeoutMs} 毫秒，${config.model.apiKeySet ? '带' : '不带'} API 密钥`,
        `- 上限：${list(config.limits)}`,
        `- 压缩：${list(config.compaction)}`,
        `- 人设：${config.profile.name}（${config.profile.path}，${config.profile.timezone}，persona sha256 \`${config.profile.personaSha256.slice(0, 12)}\`）；网页上说话的人：${config.person.name}`,
        `- 评测参数：${list(snapshot.options)}；Node.js ${config.node}`,
        `- 可视化报告和指标说明见 \`evals/results/html/${snapshot.name}/\` 下的同名 \`.html\`；系统提示词和工具定义的全文在同名 \`.json\` 里。`,
        '',
        '## 汇总',
        '',
        summaryTable(snapshot),
        '',
        '## 回复原文',
    ];
    for (const scenario of snapshot.scenarios) {
        lines.push('', `### ${scenario.id}「${scenario.message}」`, '', scenario.purpose, '');
        scenario.samples.forEach((sample, index) => {
            lines.push(`${index + 1}. ${describeSample(sample)}`);
        });
    }
    return `${lines.join('\n')}\n`;
}

/**
 * 一次采样的一行描述：调用路径、对方收到的话、没有发出的文字和错误。
 *
 * @param sample - 采样。
 * @returns 例如 `note_write → send 「记下了 / 不过……」`。
 */
function describeSample(sample: Sample): string {
    const parts = [sample.path.map((step) => step.join('+')).join(' → ')];
    if (sample.delivered.length > 0) {
        parts.push(`「${sample.delivered.join(' / ')}」`);
    }
    if (sample.unsent !== null) {
        parts.push(`（未发出）${sample.unsent.replace(/\s*\n+\s*/g, ' / ')}`);
    }
    const failures = sample.tools
        .filter((use) => use.error)
        .map((use) => `${use.name}：${use.error}`);
    if (failures.length > 0) {
        parts.push(`（工具出错）${failures.join('；').replace(/\s*\n\s*/g, ' ')}`);
    }
    if (sample.error) {
        parts.push(`（运行失败）${sample.error}`);
    }
    return parts.join(' ');
}

/**
 * 求平均值。
 *
 * @param values - 数值。
 * @returns 平均值；没有数值时为 null。
 */
function average(values: readonly number[]): number | null {
    return values.length === 0
        ? null
        : values.reduce((sum, value) => sum + value, 0) / values.length;
}

/**
 * 快照文件名里的时间，用本机时区。
 *
 * @param ms - 时间（毫秒）。
 * @returns 例如 `2026-10-23T1630`。
 */
function fileStamp(ms: number): string {
    const date = new Date(ms);
    const pad = (value: number): string => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}${pad(date.getMinutes())}`;
}
