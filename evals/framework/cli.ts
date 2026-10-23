/**
 * 模型效果评测的命令行入口。
 *
 * 用法（在仓库根目录）：
 *
 * ```sh
 * pnpm core:eval                         # 列出全部评测
 * pnpm core:eval first-reply             # 运行一个评测
 * pnpm core:eval all --samples 10        # 运行全部评测，每个场景采样 10 次
 * pnpm core:eval session --gap 70        # 连续对话中两条消息间隔 70 秒
 * pnpm core:eval render                  # 从全部 .json 快照重新生成 .md 和 .html
 * ```
 *
 * 参数：
 * - `--samples N`：每个场景采样几次；`session` 评测为跑几段对话。缺省用各评测自己的值。
 * - `--concurrency N`：同时进行的采样数，缺省 6。
 * - `--gap S`：`session` 评测中两条消息之间等待的秒数，缺省 5。
 * - `--allow-dirty`：有未提交的修改时也运行，只打印汇总表，不保存快照。用于改提示词时先试试看。
 * - `--only a,b`：只跑这几个场景（逗号分隔的场景编号），只对单独采样的评测有效。快照里的
 *   场景列表就是实际跑过的场景。
 *
 * 评测前必须先提交影响结果的代码（范围见 `provenance.ts`）：快照要绑定一个提交，以后才能知道
 * 结果是哪一版代码得出的。每个评测结束后在终端打印汇总表，并在
 * `evals/results/` 写入快照和报告，快照里记录提交号和运行配置。
 */
import { EVALS } from '../core/index.js';
import {
    inPool,
    loadEvalEnv,
    runScenario,
    runSession,
    type EvalDefinition,
    type EvalEnv,
    type Sample,
    type SampleRun,
} from './harness.js';
import { codeVersion, type CodeVersion } from './provenance.js';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
    SNAPSHOTS_DIR,
    printSummary,
    rerender,
    saveSnapshot,
    toSnapshot,
    type ScenarioResult,
} from './report.js';

/** 命令行参数。 */
interface Options {
    /** 要运行的评测名；`all` 表示全部。 */
    readonly names: readonly string[];
    /** 每个场景的采样次数；null 表示用评测自己的缺省值。 */
    readonly samples: number | null;
    /** 并发上限。 */
    readonly concurrency: number;
    /** 连续对话中两条消息的间隔（秒）。 */
    readonly gapSeconds: number;
    /** 有未提交的修改时也运行，但不保存快照。 */
    readonly allowDirty: boolean;
    /** 只跑这些场景；null 表示全部。 */
    readonly only: readonly string[] | null;
}

/**
 * 解析命令行参数。
 *
 * @param args - `process.argv` 去掉前两项。
 * @returns 解析后的参数。
 * @throws 参数值不是正整数（`--gap` 可以为 0）时抛出。
 */
function parseOptions(args: readonly string[]): Options {
    const names: string[] = [];
    const numbers: Record<string, number> = {};
    let allowDirty = false;
    let only: string[] | null = null;
    for (let index = 0; index < args.length; index += 1) {
        const arg = args[index]!;
        if (arg === '--allow-dirty') {
            allowDirty = true;
        } else if (arg === '--only') {
            only = (args[index + 1] ?? '').split(',').filter(Boolean);
            if (only.length === 0) {
                throw new Error('参数 --only 需要场景编号，例如 --only chat-1,chat-4。');
            }
            index += 1;
        } else if (arg.startsWith('--')) {
            const value = Number(args[index + 1]);
            if (!Number.isInteger(value) || value < (arg === '--gap' ? 0 : 1)) {
                throw new Error(`参数 ${arg} 需要一个正整数。`);
            }
            numbers[arg.slice(2)] = value;
            index += 1;
        } else {
            names.push(arg);
        }
    }
    return {
        names,
        samples: numbers.samples ?? null,
        concurrency: numbers.concurrency ?? 6,
        gapSeconds: numbers.gap ?? 5,
        allowDirty,
        only,
    };
}

/**
 * 运行一个评测，打印汇总表；代码没有未提交的修改时保存快照。
 *
 * @param env - 评测环境。
 * @param code - 代码版本。
 * @param full - 评测；`--only` 时只跑其中的部分场景。
 * @param options - 命令行参数。
 * @returns 快照中 `.html` 报告的路径；没有保存时为 null。
 */
async function runEval(
    env: EvalEnv,
    code: CodeVersion,
    full: EvalDefinition,
    options: Options,
): Promise<string | null> {
    const only = options.only;
    const definition =
        only && full.mode === 'independent'
            ? {
                  ...full,
                  scenarios: full.scenarios.filter((scenario) => only.includes(scenario.id)),
              }
            : full;
    if (definition.scenarios.length === 0) {
        throw new Error(`${full.name} 里没有场景 ${only?.join('、')}。`);
    }
    const samples = options.samples ?? definition.defaultSamples;
    const startedAt = Date.now();
    const runs: SampleRun[][] = definition.scenarios.map(() => []);
    if (definition.mode === 'independent') {
        const tasks = definition.scenarios.flatMap((scenario, index) =>
            Array.from({ length: samples }, () => async () => {
                runs[index]!.push(await runScenario(env, scenario));
                progress(runs, samples);
            }),
        );
        await inPool(tasks, options.concurrency);
    } else {
        const messages = definition.scenarios.map((scenario) => scenario.message);
        const sessions = await inPool(
            Array.from(
                { length: samples },
                () => () => runSession(env, messages, options.gapSeconds * 1000),
            ),
            options.concurrency,
        );
        for (const sessionRuns of sessions) {
            sessionRuns.forEach((run, index) => runs[index]!.push(run));
        }
    }
    const scenarios: ScenarioResult[] = definition.scenarios.map((scenario, index) => ({
        scenario,
        samples: runs[index]!.map((run): Sample => run.sample),
    }));
    const snapshot = toSnapshot({
        name: definition.name,
        purpose: definition.purpose,
        code,
        config: env.config,
        startedAt,
        finishedAt: Date.now(),
        options: {
            samples,
            ...(definition.mode === 'session' ? { gapSeconds: options.gapSeconds } : {}),
        },
        prompt: runs.flat().find((run) => run.prompt)?.prompt ?? null,
        scenarios,
    });
    printSummary(snapshot);
    return code.uncommitted.length === 0 ? saveSnapshot(snapshot) : null;
}

/**
 * 在终端同一行显示进度。
 *
 * @param runs - 各场景已完成的采样。
 * @param samples - 每个场景的采样次数。
 */
function progress(runs: readonly (readonly SampleRun[])[], samples: number): void {
    const done = runs.reduce((sum, list) => sum + list.length, 0);
    process.stdout.write(`\r已完成 ${done}/${runs.length * samples}`);
}

/**
 * 全部已保存快照的 `.json` 路径。
 *
 * @returns `evals/results/snapshots/<评测名>/*.json`。
 */
function allSnapshots(): string[] {
    const root = SNAPSHOTS_DIR;
    return readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .flatMap((entry) =>
            readdirSync(join(root, entry.name))
                .filter((file) => file.endsWith('.json'))
                .map((file) => join(root, entry.name, file)),
        );
}

/** 入口：解析参数，列出、运行评测或重新生成报告。 */
async function main(): Promise<void> {
    const options = parseOptions(process.argv.slice(2));
    if (options.names.length === 0) {
        console.log('可用的评测：');
        for (const definition of Object.values(EVALS)) {
            console.log(`- ${definition.name}：${definition.purpose}`);
        }
        return;
    }
    if (options.names[0] === 'render') {
        const paths = options.names.length > 1 ? options.names.slice(1) : allSnapshots();
        for (const path of paths) {
            console.log(rerender(path));
        }
        return;
    }
    const names = options.names.includes('all') ? Object.keys(EVALS) : options.names;
    const unknown = names.filter((name) => !EVALS[name]);
    if (unknown.length > 0) {
        throw new Error(`没有这些评测：${unknown.join('、')}。`);
    }
    const code = codeVersion();
    if (code.uncommitted.length > 0) {
        const files = code.uncommitted.map((line) => `  ${line}`).join('\n');
        if (!options.allowDirty) {
            throw new Error(
                `评测前先提交这些修改，快照要绑定一个提交：\n${files}\n只想试试看时加 --allow-dirty（不保存快照）。`,
            );
        }
        console.warn(`有未提交的修改，只打印汇总表，不保存快照：\n${files}`);
    }
    const env = loadEvalEnv();
    for (const name of names) {
        const path = await runEval(env, code, EVALS[name]!, options);
        console.log(path ? `\n报告：${path}（提交 ${code.short}）` : '\n未保存快照。');
    }
}

main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
});
