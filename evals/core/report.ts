/**
 * 评测结果的统计与快照：每个场景汇总通用指标和场景自己的检查项，在终端打印汇总表，并把
 * 汇总、提示词和每次采样的原文保存到 `evals/core/results/<评测名>/`。
 *
 * 每次运行写两个同名文件：
 * - `.json`：完整记录，包括交给模型的系统提示词和工具定义，便于以后精确对比；
 * - `.md`：汇总表和回复原文，便于人读和在评审中引用。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import type { PromptRecord, Sample, Scenario } from './harness.js';
import type { CodeVersion, RunConfig } from './provenance.js';

/** 一个场景的全部采样。 */
export interface ScenarioResult {
    /** 场景。 */
    readonly scenario: Scenario;
    /** 采样，顺序即执行顺序。 */
    readonly samples: readonly Sample[];
}

/** 一次评测运行的全部结果。 */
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

/** 一组采样的通用指标，每项是“满足的次数 / 总次数”或平均值。 */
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

/** 快照目录：`evals/core/results`。 */
const RESULTS_DIR = resolve('evals/core/results');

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
 * 在终端打印汇总表。
 *
 * @param result - 评测结果。
 */
export function printSummary(result: EvalResult): void {
    console.log(`\n${result.name}：${result.purpose}\n`);
    console.log(summaryTable(result));
}

/**
 * 把快照写到 `evals/core/results/<评测名>/`，文件名是本机时间、短提交号和模型名。
 *
 * @param result - 评测结果，代码版本必须没有未提交的修改。
 * @returns 写出的 `.md` 文件路径（相对仓库根目录）。
 * @throws 代码版本有未提交的修改时抛出：快照必须能对应到一个提交。
 */
export function saveReport(result: EvalResult): string {
    if (result.code.uncommitted.length > 0) {
        throw new Error('有未提交的修改，不能保存快照。');
    }
    const dir = join(RESULTS_DIR, result.name);
    mkdirSync(dir, { recursive: true });
    const model = result.config.model.name.replace(/[^\w.-]+/g, '_');
    const base = join(dir, `${fileStamp(result.startedAt)}-${result.code.short}-${model}`);
    writeFileSync(
        `${base}.json`,
        `${JSON.stringify(
            {
                ...result,
                scenarios: result.scenarios.map(({ scenario, samples }) => ({
                    id: scenario.id,
                    purpose: scenario.purpose,
                    message: scenario.message,
                    metrics: commonMetrics(samples),
                    checks: checkCounts(scenario, samples),
                    samples,
                })),
            },
            null,
            2,
        )}\n`,
    );
    writeFileSync(`${base}.md`, markdown(result));
    return relative(process.cwd(), `${base}.md`);
}

/**
 * 统计一个场景的检查项。
 *
 * @param scenario - 场景。
 * @param samples - 采样。
 * @returns 检查项名称 → 出现次数。
 */
function checkCounts(scenario: Scenario, samples: readonly Sample[]): Record<string, number> {
    return Object.fromEntries(
        Object.entries(scenario.checks ?? {}).map(([name, check]) => [
            name,
            samples.filter(check).length,
        ]),
    );
}

/**
 * 汇总表：每个场景一行，最后一行是全部场景合计。
 *
 * @param result - 评测结果。
 * @returns Markdown 表格。
 */
function summaryTable(result: EvalResult): string {
    const header = [
        '| 场景 | 收到回复 | 未发出的文字 | end_turn | 漏填 end_turn | 查找前结束 | 模型调用 | 每次 send 条数 | 首次缓存命中 | 场景检查 |',
        '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ];
    const row = (label: string, samples: readonly Sample[], checks: string): string => {
        const m = commonMetrics(samples);
        const of = (value: number): string => `${value}/${m.samples}`;
        return `| ${[
            label,
            of(m.replied),
            of(m.unsent),
            of(m.endTurn),
            of(m.missingEndTurn),
            of(m.endedBeforeLookup),
            m.modelCalls.toFixed(1),
            m.messagesPerSend === null ? '—' : m.messagesPerSend.toFixed(1),
            m.cacheHit === null ? '—' : `${Math.round(m.cacheHit * 100)}%`,
            checks || '—',
        ].join(' | ')} |`;
    };
    const rows = result.scenarios.map(({ scenario, samples }) =>
        row(
            `${scenario.id}「${scenario.message}」`,
            samples,
            Object.entries(checkCounts(scenario, samples))
                .map(([name, value]) => `${name} ${value}/${samples.length}`)
                .join('；'),
        ),
    );
    const all = result.scenarios.flatMap(({ samples }) => samples);
    return [...header, ...rows, row('合计', all, '')].join('\n');
}

/**
 * 快照的 Markdown 版本：说明、代码版本与运行配置、汇总表和每次采样的原文。
 *
 * @param result - 评测结果。
 * @returns Markdown 文本。
 */
function markdown(result: EvalResult): string {
    const { code, config } = result;
    const list = (values: Readonly<Record<string, number>>): string =>
        Object.entries(values)
            .map(([key, value]) => `${key}=${value}`)
            .join('，');
    const lines = [
        `# ${result.name}`,
        '',
        result.purpose,
        '',
        `- 时间：${new Date(result.startedAt).toISOString()}，用时 ${Math.round((result.finishedAt - result.startedAt) / 1000)} 秒`,
        `- 代码：\`${code.commit}\`（${code.subject}，${code.committedAt}）`,
        `- 模型：${config.model.name}，${config.model.baseUrl}，超时 ${config.model.timeoutMs} 毫秒，${config.model.apiKeySet ? '带' : '不带'} API 密钥`,
        `- 上限：${list(config.limits)}`,
        `- 压缩：${list(config.compaction)}`,
        `- 人设：${config.profile.name}（${config.profile.path}，${config.profile.timezone}，persona sha256 \`${config.profile.personaSha256.slice(0, 12)}\`）；网页上说话的人：${config.person.name}`,
        `- 评测参数：${list(result.options)}；Node.js ${config.node}`,
        '- 指标说明见 `evals/core/README.md`；系统提示词和工具定义的全文在同名 `.json` 里。',
        '',
        '## 汇总',
        '',
        summaryTable(result),
        '',
        '## 回复原文',
    ];
    for (const { scenario, samples } of result.scenarios) {
        lines.push('', `### ${scenario.id}「${scenario.message}」`, '', scenario.purpose, '');
        samples.forEach((sample, index) => {
            lines.push(`${index + 1}. ${describe(sample)}`);
        });
    }
    return `${lines.join('\n')}\n`;
}

/**
 * 一次采样的一行描述：调用路径、对方收到的话、没有发出的文字和错误。
 *
 * @param sample - 采样。
 * @returns 例如 `note_write → send：「记下了 / 不过……」`。
 */
function describe(sample: Sample): string {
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
