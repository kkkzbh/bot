/**
 * 模型效果评测的运行部分：用真实运行时和在线模型跑场景，把每次运行整理成一份采样记录。
 *
 * 评测与 `tests/` 里的测试分开：
 * - 测试用脚本化的假模型检查程序功能，结果确定，必须全部通过；
 * - 评测调用在线模型，看模型在当前提示词和工具定义下怎么做，结果是比例，每次都有波动。
 *   评测不判定通过与否，只统计并保存原文，用来比较修改前后的效果。
 *
 * 每次采样新建一个内存数据库、运行时，以及临时的文件库和工作区，走与线上相同的路径：组装
 * 系统提示词与对话记录、主智能体循环、执行工具（包括 `bash`）。渠道是网页渠道（发言只落库，
 * 不投递）；模型、人设和上限读本机配置，即 `.env.local` 与 `.runtime/core/profile.yaml`，与
 * `pnpm core:start` 相同。
 *
 * 任务执行者换成只记录、不执行的替身：评测看的是模型会不会派任务、怎么写任务说明，不等 Codex
 * 真的做完。
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { basename, join, relative, resolve } from 'node:path';
import type { AgentProfile, Person } from '../../src/core/agent/context.js';
import type { AgentLimits } from '../../src/core/agent/limits.js';
import { FileLibrary } from '../../src/core/files.js';
import {
    contentText,
    type ModelMessage,
    type ModelPort,
    type ModelToolSpec,
} from '../../src/core/model.js';
import { AgentRuntime, type CompactionOptions } from '../../src/core/runtime.js';
import type {
    OutboundRecord,
    PromptSection,
    RunStatus,
    RunStepRecord,
    TaskRecord,
} from '../../src/core/store/types.js';
import type { TaskEventSink, TaskInput, TaskRunner } from '../../src/core/tasks.js';
import { WEB_CHANNEL, WebChannel } from '../../src/host/channels/web.js';
import {
    environmentNote,
    loadHostConfig,
    loadProfile,
    shellEnvironment,
} from '../../src/host/config.js';
import { ModelImages } from '../../src/host/images.js';
import { OpenAiChatModel } from '../../src/host/model/openai-chat.js';
import { SqliteCoreStore } from '../../src/host/sqlite-store.js';
import { safeUrl, sha256, type RunConfig } from './provenance.js';

/** 每次采样的临时文件库和工作区放在这里，采样结束后删除。 */
const SCRATCH_ROOT = resolve('.runtime/evals/scratch');

/** 评测用到的本机配置：模型、人设、网页上和它说话的人、上限。 */
export interface EvalEnv {
    /**
     * 创建在线模型。每次采样的文件库不同，模型要能读出这次采样里的图片，所以每次新建。
     *
     * @param files - 这次采样的文件库。
     * @returns 模型。
     */
    readonly createModel: (files: FileLibrary) => ModelPort;
    /** 智能体的人设。 */
    readonly profile: AgentProfile;
    /** 网页上和它说话的人。 */
    readonly person: Person;
    /** 步数与 token 上限。 */
    readonly limits: AgentLimits;
    /** 对话记录的压缩设置。 */
    readonly compaction: CompactionOptions;
    /** 记进快照的运行配置。 */
    readonly config: RunConfig;
}

/**
 * 一个场景：在什么样的对话里，什么时间收到哪条消息。
 */
export interface Scenario {
    /** 场景编号，用在输出和快照里。 */
    readonly id: string;
    /** 一句话说明这个场景看什么。 */
    readonly purpose: string;
    /** 对方发来的消息。 */
    readonly message: string;
    /** 收到消息的时间（毫秒）；连续对话中由评测按实际间隔决定，不使用这个值。 */
    readonly at?: number;
    /** 事先记下的笔记，新对话开头的笔记快照会列出它们。 */
    readonly notes?: readonly string[];
    /** 事先已有的对话记录，包括开头的笔记快照；省略时是全新对话。 */
    readonly history?: readonly ModelMessage[];
    /** 消息带的附件：仓库里的文件路径，相对仓库根目录。 */
    readonly attachments?: readonly string[];
    /** 这个场景单独统计的检查项。 */
    readonly checks?: readonly Check[];
}

/**
 * 指标或检查项的期望方向：`higher` 越多越好，`lower` 越少越好，`none` 只观察、不分好坏。
 */
export type Better = 'higher' | 'lower' | 'none';

/** 场景自己的一个检查项：数一数有多少次采样出现了某种情况。 */
export interface Check {
    /** 显示名称，写成“出现了什么”，例如“调用了 note_write”。 */
    readonly name: string;
    /** 这个检查看什么、怎么判断，显示在报告里。 */
    readonly meaning: string;
    /** 期望方向。 */
    readonly better: Better;
    /**
     * 判断一次采样是否出现这种情况。按关键词判断的检查只做粗筛，会有误报和漏报，结论以
     * 回复原文为准。
     */
    readonly test: (sample: Sample) => boolean;
}

/** 一个评测：要回答的问题和一组场景。 */
export interface EvalDefinition {
    /** 评测名，命令行参数和快照目录都用它。 */
    readonly name: string;
    /** 这个评测看什么、为什么要看，写进快照。 */
    readonly purpose: string;
    /**
     * 场景怎么跑：
     * - `independent`：每个场景单独采样，每次都是新的数据库；
     * - `session`：全部场景按顺序在同一段对话里发出，一次采样是一整段对话。
     */
    readonly mode: 'independent' | 'session';
    /** 默认每个场景采样几次（`session` 为几段对话）。 */
    readonly defaultSamples: number;
    /** 场景。 */
    readonly scenarios: readonly Scenario[];
}

/** 一次 `send` 调用。 */
export interface SendCall {
    /** 模型给出的 `messages` 参数原样。 */
    readonly messages: unknown;
    /** `end_turn` 参数：true、false，或者模型没有填写。 */
    readonly endTurn: boolean | 'missing';
    /** 工具执行失败的原因，例如参数校验失败；成功时为 null。 */
    readonly error: string | null;
}

/** 一次工具调用及其结果。 */
export interface ToolUse {
    /** 工具名。 */
    readonly name: string;
    /** 模型给出的参数。 */
    readonly arguments: unknown;
    /** 失败原因；成功时为 null。 */
    readonly error: string | null;
}

/** 一次采样：一条消息触发的一次运行里，模型做了什么、对方收到了什么。 */
export interface Sample {
    /** 运行结束时的状态。 */
    readonly status: RunStatus;
    /** 模型调用次数。 */
    readonly modelCalls: number;
    /** 每次模型调用请求的工具，按顺序；没有调用工具的一步记为 `text`。 */
    readonly path: readonly (readonly string[])[];
    /** 全部工具调用，按执行顺序。 */
    readonly tools: readonly ToolUse[];
    /** 其中的 `send` 调用。 */
    readonly sends: readonly SendCall[];
    /** 同一步里既调用查找工具、又用 `send` 结束本轮：没看到查找结果就说完了。 */
    readonly endedBeforeLookup: boolean;
    /**
     * 对方实际收到的消息，按发出顺序。文字原样记录；图片、文件和 HTML 卡片记成
     * `[图片 名字]`、`[文件 名字]`、`[HTML 卡片 标题]`，后面跟着说明。
     */
    readonly delivered: readonly string[];
    /** 模型最后写下、没有经过 `send` 的文字；对方看不到。 */
    readonly unsent: string | null;
    /** 第一次模型调用的输入 tokens 和其中命中缓存的部分；提供方没有报告缓存时为 null。 */
    readonly firstCall: { readonly tokensIn: number; readonly cached: number | null } | null;
    /** 运行失败的原因；没有失败时为 null。 */
    readonly error: string | null;
}

/** 这次评测实际交给模型的系统提示词分段和工具定义，记进快照。 */
export interface PromptRecord {
    /** 系统提示词分段。 */
    readonly sections: readonly PromptSection[];
    /** 工具定义。 */
    readonly tools: readonly ModelToolSpec[];
}

/** 一次采样的结果和这次运行实际使用的提示词。 */
export interface SampleRun {
    /** 采样记录。 */
    readonly sample: Sample;
    /** 实际使用的提示词；运行没有保存上下文时为 null。 */
    readonly prompt: PromptRecord | null;
}

/** 查找类工具：调用后要看到结果才能回答。 */
const LOOKUP_TOOLS = new Set(['note_search']);

/**
 * 读取本机配置，并整理出记进快照的运行配置（不含 API 密钥）。
 *
 * @returns 评测环境。
 * @throws 环境变量不合法时抛出。
 */
export function loadEvalEnv(): EvalEnv {
    const config = loadHostConfig(process.env, process.cwd());
    const { profile, webPerson } = loadProfile(config.profilePath);
    return {
        createModel: (files) => {
            const images = new ModelImages(files, (message, error) =>
                console.error(message, error),
            );
            return new OpenAiChatModel({
                ...config.model,
                imageUrl: (part) => images.dataUrl(part),
            });
        },
        profile,
        person: webPerson,
        limits: config.limits,
        compaction: config.compaction,
        config: {
            model: {
                name: config.model.model,
                baseUrl: safeUrl(config.model.baseUrl),
                timeoutMs: config.model.timeoutMs,
                apiKeySet: config.model.apiKey !== undefined,
            },
            limits: { ...config.limits },
            compaction: { ...config.compaction },
            profile: {
                path: relative(process.cwd(), config.profilePath),
                name: profile.name,
                timezone: profile.timezone,
                personaSha256: sha256(profile.persona),
            },
            person: { id: webPerson.id, name: webPerson.name },
            node: process.version,
        },
    };
}

/**
 * 在新的内存数据库里跑一个场景：写入事先的笔记和对话记录，收到消息，等这次运行结束。
 *
 * @param env - 评测环境。
 * @param scenario - 场景；`at` 必填。
 * @returns 采样记录和这次运行实际使用的提示词。
 * @throws 场景没有 `at` 时抛出。
 */
export async function runScenario(env: EvalEnv, scenario: Scenario): Promise<SampleRun> {
    if (scenario.at === undefined) {
        throw new Error(`场景 ${scenario.id} 没有设置收到消息的时间。`);
    }
    const at = scenario.at;
    const store = new SqliteCoreStore(':memory:');
    const started = Date.now();
    const { runtime, files, scratch } = createRuntime(
        env,
        store,
        () => at + (Date.now() - started),
    );
    try {
        for (const text of scenario.notes ?? []) {
            store.writeNote({ scope: 'shared', text, sourceRunId: null }, at - 3_600_000);
        }
        if (scenario.history) {
            const segment = store.startSegment(
                { conversation: WEB_CHANNEL, reason: 'start' },
                at - 3_600_000,
            );
            for (const message of scenario.history) {
                store.appendTranscript(
                    { segmentId: segment.id, runId: null, message },
                    at - 60_000,
                );
                // 已有对话里写过的笔记也要真的存在，否则 note_search 查不到对话里明明记过的事。
                for (const text of writtenNotes(message)) {
                    store.writeNote({ scope: 'shared', text, sourceRunId: null }, at - 60_000);
                }
            }
        }
        const attachments: string[] = [];
        for (const path of scenario.attachments ?? []) {
            const file = await files.put({
                name: basename(path),
                bytes: readFileSync(resolve(path)),
                source: 'upload',
            });
            attachments.push(file.id);
        }
        return await say(runtime, store, scenario.message, 'eval-0', attachments);
    } finally {
        await runtime.stop();
        store.close();
        await rm(scratch, { recursive: true, force: true });
    }
}

/**
 * 在同一个对话里依次发出几条消息，每条等运行结束、再隔一段时间发下一条。用来看连续对话中的
 * 表现，包括对话记录变长后的缓存命中。
 *
 * @param env - 评测环境。
 * @param messages - 依次发出的消息。
 * @param gapMs - 两条消息之间的间隔（毫秒），按真实时间等待。
 * @returns 每条消息对应的采样，与 `messages` 一一对应。
 */
export async function runSession(
    env: EvalEnv,
    messages: readonly string[],
    gapMs: number,
): Promise<SampleRun[]> {
    const store = new SqliteCoreStore(':memory:');
    const { runtime, scratch } = createRuntime(env, store, Date.now);
    const runs: SampleRun[] = [];
    try {
        for (const [index, message] of messages.entries()) {
            if (index > 0) {
                await new Promise((resolve) => setTimeout(resolve, gapMs));
            }
            runs.push(await say(runtime, store, message, `eval-${index}`, []));
        }
        return runs;
    } finally {
        await runtime.stop();
        store.close();
        await rm(scratch, { recursive: true, force: true });
    }
}

/**
 * 以有限并发执行一组任务。
 *
 * @param tasks - 任务。
 * @param concurrency - 同时执行的上限。
 * @returns 各任务的结果，与 `tasks` 一一对应。
 */
export async function inPool<T>(
    tasks: readonly (() => Promise<T>)[],
    concurrency: number,
): Promise<T[]> {
    const results: T[] = new Array(tasks.length);
    let next = 0;
    const worker = async (): Promise<void> => {
        while (next < tasks.length) {
            const index = next;
            next += 1;
            results[index] = await tasks[index]!();
        }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, worker));
    return results;
}

/**
 * 检查项：这次运行成功调用了某个工具。
 *
 * @param tool - 工具名。
 * @param better - 期望方向：该调用时为 `higher`，不必调用时为 `lower`。
 * @returns 检查项。
 */
export function calledCheck(tool: string, better: Better): Check {
    return {
        name: `调用了 ${tool}`,
        meaning: `这次运行成功调用了 ${tool}。`,
        better,
        test: (sample) => called(sample, tool),
    };
}

/**
 * 检查项：回复里出现了某个说法。
 *
 * @param name - 显示名称。
 * @param pattern - 在对方收到的文字里匹配的正则。
 * @param better - 期望方向。
 * @param meaning - 说明；省略时写成“对方收到的文字匹配 …”。
 * @returns 检查项。
 */
export function replyCheck(name: string, pattern: RegExp, better: Better, meaning?: string): Check {
    return {
        name,
        meaning: meaning ?? `对方收到的文字匹配 ${pattern.source}。`,
        better,
        test: (sample) => pattern.test(replyText(sample)),
    };
}

/**
 * 对方实际收到的全部文字，连成一段，便于检查项匹配。
 *
 * @param sample - 采样。
 * @returns 收到的消息用换行连接。
 */
export function replyText(sample: Sample): string {
    return sample.delivered.join('\n');
}

/**
 * 这次运行是否成功调用过某个工具。
 *
 * @param sample - 采样。
 * @param tool - 工具名。
 * @returns 至少有一次成功调用时为 true。
 */
export function called(sample: Sample, tool: string): boolean {
    return sample.tools.some((use) => use.name === tool && use.error === null);
}

/**
 * 解析收到消息时加的时间前缀，用于从真实对话记录中截取场景。前缀按东八区记录。
 *
 * @param content - 带时间前缀的消息，例如 `[2026/10/22周四 23:56] 你现在在干嘛`。
 * @returns 收到的时间（毫秒）。
 * @throws 没有时间前缀时抛出。
 */
export function stampTime(content: string): number {
    const match = /^\[(\d{4})\/(\d{2})\/(\d{2})\S* (\d{2}):(\d{2})\]/.exec(content);
    if (!match) {
        throw new Error(`消息没有时间前缀：${content}`);
    }
    const [, year, month, day, hour, minute] = match;
    return Date.parse(`${year}-${month}-${day}T${hour}:${minute}:00+08:00`);
}

/**
 * 截取一段对话记录中某条收到的消息之前的部分，作为场景的已有对话。
 *
 * @param messages - 完整的对话记录。
 * @param text - 那条消息的正文，不含时间前缀。
 * @returns `history` 是之前的记录，`at` 是那条消息收到的时间。
 * @throws 找不到这条消息时抛出。
 */
export function before(
    messages: readonly ModelMessage[],
    text: string,
): { readonly history: readonly ModelMessage[]; readonly at: number } {
    const index = messages.findIndex(
        (message) => message.role === 'user' && contentText(message.content).endsWith(`] ${text}`),
    );
    if (index < 0) {
        throw new Error(`对话记录里没有这条消息：${text}`);
    }
    return {
        history: messages.slice(0, index),
        at: stampTime(contentText(messages[index]!.content)),
    };
}

/**
 * 一条对话记录里 `note_write` 调用写下的笔记。
 *
 * @param message - 对话记录中的一条消息。
 * @returns 笔记内容；不是 assistant 消息或没有 `note_write` 调用时为空数组。
 */
function writtenNotes(message: ModelMessage): string[] {
    if (message.role !== 'assistant') {
        return [];
    }
    return (message.toolCalls ?? []).flatMap((call) => {
        if (call.name !== 'note_write') {
            return [];
        }
        const text = (JSON.parse(call.arguments) as { text?: unknown }).text;
        return typeof text === 'string' ? [text] : [];
    });
}

/**
 * 只记录、不执行的任务执行者。评测看模型会不会派任务、怎么写说明，任务本身不运行。
 */
class RecordingTaskRunner implements TaskRunner {
    /** 执行者名称。 */
    readonly name = 'eval';
    /** 评测不运行任务，配置只是占位。 */
    readonly config = { model: 'eval', effort: 'none', sandbox: 'none' };

    /** 不需要报告进展。 */
    attach(_sink: TaskEventSink): void {}

    /**
     * 记下开始，返回一个假的线程编号。
     *
     * @param task - 任务。
     * @param _input - 输入。
     * @returns 线程编号。
     */
    async start(task: TaskRecord, _input: TaskInput) {
        return { threadId: `eval-${task.id}` };
    }

    /**
     * 任务都还在运行，消息插进当前一轮。
     *
     * @returns `steered`。
     */
    async continue() {
        return 'steered' as const;
    }

    /**
     * 停止总是成功。
     *
     * @returns true。
     */
    async stop() {
        return true;
    }
}

/**
 * 创建一个连到网页渠道的运行时，文件库和工作区放在新的临时目录里。
 *
 * @param env - 评测环境。
 * @param store - 存储。
 * @param now - 取当前时间。
 * @returns 运行时、文件库和临时目录（采样结束后删除）。
 */
function createRuntime(env: EvalEnv, store: SqliteCoreStore, now: () => number) {
    const scratch = join(SCRATCH_ROOT, randomUUID());
    mkdirSync(scratch, { recursive: true });
    const files = new FileLibrary(store, join(scratch, 'files'));
    const runtime = new AgentRuntime({
        store,
        model: env.createModel(files),
        channels: { [WEB_CHANNEL]: new WebChannel(env.person) },
        profile: env.profile,
        limits: env.limits,
        compaction: env.compaction,
        files,
        workspaceRoot: join(scratch, 'workspace'),
        environment: environmentNote(process.env),
        shellEnv: shellEnvironment(process.env),
        taskRunner: new RecordingTaskRunner(),
        now,
        logError: (message, error) => console.error(message, error),
    });
    return { runtime, files, scratch };
}

/**
 * 对方收到的一条消息写成一行文字。
 *
 * @param outbound - 发送记录。
 * @returns 文字原样返回；图片、文件和 HTML 卡片写成带种类的一行。
 */
function describeOutbound(outbound: OutboundRecord): string {
    switch (outbound.kind) {
        case 'text':
            return outbound.text;
        case 'html':
            return `[HTML 卡片 ${outbound.title ?? ''}]`;
        default: {
            const label = outbound.kind === 'image' ? '图片' : '文件';
            const caption = outbound.text ? ` ${outbound.text}` : '';
            return `[${label} ${outbound.file?.name ?? ''}]${caption}`;
        }
    }
}

/**
 * 发一条消息，等运行结束，整理出这次运行的采样。
 *
 * @param runtime - 运行时。
 * @param store - 运行时使用的存储。
 * @param text - 消息正文。
 * @param clientMessageId - 去重编号，同一个运行时内不能重复。
 * @param attachments - 附件的文件编号。
 * @returns 采样和实际使用的提示词。
 * @throws 消息没有触发运行时抛出。
 */
async function say(
    runtime: AgentRuntime,
    store: SqliteCoreStore,
    text: string,
    clientMessageId: string,
    attachments: readonly string[],
): Promise<SampleRun> {
    const event = runtime.receiveMessage({
        channel: WEB_CHANNEL,
        text,
        attachments,
        clientMessageId,
    });
    await runtime.idle();
    const run = store.listRuns(1)[0];
    if (!run || run.triggerEventId !== event.id) {
        throw new Error(`消息“${text}”没有触发运行。`);
    }
    const detail = runtime.run(run.id)!;
    const delivered = store
        .listConversation(WEB_CHANNEL, 1000)
        .flatMap((item) =>
            item.type === 'outbound' && item.outbound.runId === run.id
                ? [describeOutbound(item.outbound)]
                : [],
        );
    return {
        sample: toSample(run.status, detail.steps, delivered, run.finalText, run.error?.message),
        prompt: detail.context
            ? { sections: detail.context.sections, tools: detail.context.tools }
            : null,
    };
}

/**
 * 从运行步骤整理采样记录。模型步骤列出请求的工具调用，紧随其后的工具步骤按同样顺序记录
 * 每次调用的结果。
 *
 * @param status - 运行状态。
 * @param steps - 按序号排列的运行步骤。
 * @param delivered - 对方收到的消息。
 * @param unsent - 没有经过 `send` 的文字。
 * @param error - 运行失败的原因。
 * @returns 采样记录。
 */
function toSample(
    status: RunStatus,
    steps: readonly RunStepRecord[],
    delivered: readonly string[],
    unsent: string | null,
    error: string | undefined,
): Sample {
    const path: string[][] = [];
    const tools: ToolUse[] = [];
    const pending: { name: string; arguments: unknown }[] = [];
    let endedBeforeLookup = false;
    let firstCall: Sample['firstCall'] = null;
    for (const step of steps) {
        if (step.kind === 'model' && step.detail?.kind === 'model') {
            const calls = step.detail.toolCalls;
            path.push(calls.length > 0 ? calls.map((call) => call.name) : ['text']);
            pending.push(...calls);
            firstCall ??= { tokensIn: step.tokensIn, cached: step.detail.cachedInputTokens };
            const lookup = calls.some((call) => LOOKUP_TOOLS.has(call.name));
            const ends = calls.some((call) => call.name === 'send' && endTurnOf(call) === true);
            endedBeforeLookup ||= lookup && ends;
        } else if (step.kind === 'tool') {
            const call = pending.shift();
            tools.push({
                name: step.name ?? '',
                arguments: call?.arguments ?? null,
                error: step.error?.message ?? null,
            });
        }
    }
    const sends = tools
        .filter((use) => use.name === 'send')
        .map((use) => ({
            messages: (use.arguments as { messages?: unknown } | null)?.messages ?? null,
            endTurn: endTurnOf(use),
            error: use.error,
        }));
    return {
        status,
        modelCalls: path.length,
        path,
        tools,
        sends,
        endedBeforeLookup,
        delivered,
        unsent,
        firstCall,
        error: error ?? null,
    };
}

/**
 * 读出一次 `send` 调用的 `end_turn` 参数。
 *
 * @param call - 工具调用，`arguments` 是解析后的参数。
 * @returns 参数值；没有填写或不是布尔值时为 `missing`。
 */
function endTurnOf(call: { readonly arguments: unknown }): boolean | 'missing' {
    const value = (call.arguments as { end_turn?: unknown } | null)?.end_turn;
    return typeof value === 'boolean' ? value : 'missing';
}
