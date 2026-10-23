/**
 * 读取宿主配置：环境变量决定端口、数据目录、模型和各项上限，人设文件决定智能体是谁。
 */
import { existsSync, readFileSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod/v4';
import type { AgentProfile, Person } from '../core/agent/context.js';
import type { AgentLimits } from '../core/agent/limits.js';
import type { CompactionOptions } from '../core/runtime.js';

/**
 * 整数型环境变量：字符串转数字，必须是不小于 `min` 的整数，缺省时取 `fallback`。
 *
 * @param fallback - 缺省值。
 * @param min - 最小值，默认 1。
 * @returns 对应的 zod 结构。
 */
const integer = (fallback: number, min = 1) => z.coerce.number().int().min(min).default(fallback);

/**
 * 环境变量及其缺省值。
 *
 * - `QQBOT_CORE_HOST`、`QQBOT_CORE_PORT`：HTTP 监听地址与端口。
 * - `QQBOT_CORE_DATA_DIR`：数据目录，放数据库和人设文件。
 * - `QQBOT_CORE_WEB_DIR`：网页构建产物目录，缺省为编译后入口旁边的 `web`。
 * - `QQBOT_CORE_MODEL_*`：模型服务地址、模型名、API 密钥和超时。
 * - `QQBOT_CORE_MAX_STEPS`、`QQBOT_CORE_MAX_OUTPUT_TOKENS`、`QQBOT_CORE_RUN_TOKEN_LIMIT`、
 *   `QQBOT_CORE_DAILY_TOKEN_LIMIT`：主智能体循环的上限。
 * - `QQBOT_CORE_COMPACT_TOKENS`、`QQBOT_CORE_COMPACT_KEEP_TOKENS`：对话记录的压缩阈值，以及压缩时
 *   原样保留的最近几轮的上限（估算 tokens）。
 * - `QQBOT_CORE_TASKS`：任务执行者，`codex` 或 `off`。
 * - `QQBOT_CORE_CODEX_BIN`、`QQBOT_CORE_CODEX_MODEL`、`QQBOT_CORE_CODEX_EFFORT`：Codex 可执行文件、
 *   模型和推理强度。目标是 `gpt-6.1-luna`，但本机登录的 ChatGPT 账号不支持，先用 `gpt-6-luna`。
 * - `QQBOT_CORE_CODEX_SANDBOX`：Codex 执行命令的沙箱，`danger-full-access`（缺省，本机 Codex 的
 *   沙箱建不起来）或 `workspace-write`。
 */
const envSchema = z.object({
    QQBOT_CORE_HOST: z.string().default('127.0.0.1'),
    QQBOT_CORE_PORT: integer(5142),
    QQBOT_CORE_DATA_DIR: z.string().default('.runtime/core'),
    QQBOT_CORE_WEB_DIR: z.string().optional(),
    QQBOT_CORE_MODEL_BASE_URL: z.url().default('http://127.0.0.1:3425/v1'),
    QQBOT_CORE_MODEL: z.string().min(1).default('workbuddy-ai/deepseek-v4.1-flash'),
    QQBOT_CORE_MODEL_API_KEY: z.string().optional(),
    QQBOT_CORE_MODEL_TIMEOUT_MS: integer(120_000),
    QQBOT_CORE_MAX_STEPS: integer(16),
    QQBOT_CORE_MAX_OUTPUT_TOKENS: integer(2048),
    QQBOT_CORE_RUN_TOKEN_LIMIT: integer(200_000),
    QQBOT_CORE_DAILY_TOKEN_LIMIT: integer(2_000_000),
    QQBOT_CORE_COMPACT_TOKENS: integer(24_000),
    QQBOT_CORE_COMPACT_KEEP_TOKENS: integer(6_000),
    QQBOT_CORE_TASKS: z.enum(['codex', 'off']).default('codex'),
    QQBOT_CORE_CODEX_BIN: z.string().min(1).default('codex'),
    QQBOT_CORE_CODEX_MODEL: z.string().min(1).default('gpt-6-luna'),
    QQBOT_CORE_CODEX_EFFORT: z.string().min(1).default('high'),
    QQBOT_CORE_CODEX_SANDBOX: z
        .enum(['danger-full-access', 'workspace-write'])
        .default('danger-full-access'),
});

/** 名字里带这些词的环境变量当作密钥，不传给 `bash` 和 Codex。 */
const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|COOKIE|CREDENTIAL|SESSION/i;

/** 系统提示词里列出的命令行工具，只列本机找得到的。 */
const LISTED_TOOLS = [
    'pdftotext',
    'pdftoppm',
    'pandoc',
    'libreoffice',
    'python3',
    'magick',
    'git',
    'curl',
    'jq',
] as const;

/** 人设文件里的一个人。 */
const personSchema = z.object({
    id: z.string().trim().min(1),
    name: z.string().trim().min(1),
    notes: z.string().default(''),
});

/**
 * 人设文件 `profile.yaml` 的结构与缺省值；示例见 `config/core-profile.example.yaml`。
 *
 * - `name`、`persona`、`timezone`：智能体自己是谁、在哪个时区。
 * - `people`：它认识的人，格式相同、地位相同。
 * - `web.person`：网页上和它说话的是 `people` 里的哪个人。网页没有登录，只用于本机测试。
 */
const profileSchema = z
    .object({
        name: z.string().trim().min(1).default('小祥'),
        persona: z.string().default(''),
        timezone: z.string().default('Asia/Shanghai'),
        people: z.array(personSchema).default([{ id: 'web', name: '网页访客', notes: '' }]),
        web: z.object({ person: z.string().trim().min(1) }).default({ person: 'web' }),
    })
    .superRefine((profile, context) => {
        const ids = profile.people.map((person) => person.id);
        if (new Set(ids).size !== ids.length) {
            context.addIssue({ code: 'custom', path: ['people'], message: '编号不能重复' });
        }
        if (!ids.includes(profile.web.person)) {
            context.addIssue({
                code: 'custom',
                path: ['web', 'person'],
                message: `people 里没有编号为 ${profile.web.person} 的人`,
            });
        }
    });

/** 读取人设文件的结果。 */
export interface LoadedProfile {
    /** 智能体自己的人设。 */
    readonly profile: AgentProfile;
    /** 网页上和它说话的人。 */
    readonly webPerson: Person;
}

/** 宿主启动所需的全部配置，路径都已解析为绝对路径。 */
export interface HostConfig {
    /** HTTP 监听地址。 */
    readonly host: string;
    /** HTTP 监听端口。 */
    readonly port: number;
    /** 数据目录。 */
    readonly dataDir: string;
    /** SQLite 数据库文件，位于数据目录下的 `core.db`。 */
    readonly databasePath: string;
    /** 人设文件，位于数据目录下的 `profile.yaml`。 */
    readonly profilePath: string;
    /** 网页构建产物目录。 */
    readonly webDir: string;
    /** 文件库目录，位于数据目录下的 `files`。 */
    readonly filesDir: string;
    /** 工作区根目录，位于数据目录下的 `workspace`，每个人一个子目录。 */
    readonly workspaceDir: string;
    /** Codex 任务执行者的配置；关闭时为 null。 */
    readonly codex: {
        /** 可执行文件。 */
        readonly bin: string;
        /** 模型名。 */
        readonly model: string;
        /** 推理强度。 */
        readonly effort: string;
        /** 执行命令的沙箱。 */
        readonly sandbox: 'danger-full-access' | 'workspace-write';
    } | null;
    /** 模型服务配置，见 `OpenAiChatModel`。 */
    readonly model: {
        /** 以 `/v1` 结尾的服务地址。 */
        readonly baseUrl: string;
        /** 模型名。 */
        readonly model: string;
        /** API 密钥；本机网关不需要时省略。 */
        readonly apiKey?: string;
        /** 单次请求的超时（毫秒）。 */
        readonly timeoutMs: number;
    };
    /** 主智能体循环的上限。 */
    readonly limits: AgentLimits;
    /** 对话记录的压缩阈值与保留量。 */
    readonly compaction: CompactionOptions;
}

/**
 * 从环境变量读取宿主配置。
 *
 * @param env - 环境变量，通常是 `process.env`。
 * @param moduleDir - 编译后入口所在目录，用来定位缺省的网页目录。
 * @returns 解析后的配置。
 * @throws 环境变量不合法时抛出，错误信息列出每个不合法的变量。
 */
export function loadHostConfig(env: NodeJS.ProcessEnv, moduleDir: string): HostConfig {
    const parsed = envSchema.safeParse(env);
    if (!parsed.success) {
        throw new Error(`qqbot-core 环境变量无效：\n${z.prettifyError(parsed.error)}`);
    }
    const values = parsed.data;
    const dataDir = resolve(values.QQBOT_CORE_DATA_DIR);
    return {
        host: values.QQBOT_CORE_HOST,
        port: values.QQBOT_CORE_PORT,
        dataDir,
        databasePath: join(dataDir, 'core.db'),
        profilePath: join(dataDir, 'profile.yaml'),
        webDir: resolve(values.QQBOT_CORE_WEB_DIR ?? join(moduleDir, 'web')),
        filesDir: join(dataDir, 'files'),
        workspaceDir: join(dataDir, 'workspace'),
        codex:
            values.QQBOT_CORE_TASKS === 'codex'
                ? {
                      bin: values.QQBOT_CORE_CODEX_BIN,
                      model: values.QQBOT_CORE_CODEX_MODEL,
                      effort: values.QQBOT_CORE_CODEX_EFFORT,
                      sandbox: values.QQBOT_CORE_CODEX_SANDBOX,
                  }
                : null,
        model: {
            baseUrl: values.QQBOT_CORE_MODEL_BASE_URL,
            model: values.QQBOT_CORE_MODEL,
            ...(values.QQBOT_CORE_MODEL_API_KEY ? { apiKey: values.QQBOT_CORE_MODEL_API_KEY } : {}),
            timeoutMs: values.QQBOT_CORE_MODEL_TIMEOUT_MS,
        },
        limits: {
            maxSteps: values.QQBOT_CORE_MAX_STEPS,
            maxOutputTokens: values.QQBOT_CORE_MAX_OUTPUT_TOKENS,
            runTokenLimit: values.QQBOT_CORE_RUN_TOKEN_LIMIT,
            dailyTokenLimit: values.QQBOT_CORE_DAILY_TOKEN_LIMIT,
        },
        compaction: {
            thresholdTokens: values.QQBOT_CORE_COMPACT_TOKENS,
            keepTokens: values.QQBOT_CORE_COMPACT_KEEP_TOKENS,
        },
    };
}

/**
 * `bash` 和 Codex 使用的环境变量：继承宿主的环境，但去掉 qqbot 自己的配置（`QQBOT_` 开头，
 * 包括从 `.env.local` 读入的模型密钥）和名字像密钥的变量。命令的输出会写进对话记录和活动页，
 * 不能把密钥带出来。
 *
 * @param env - 宿主的环境变量。
 * @returns 去掉密钥后的环境变量。
 */
export function shellEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const result: NodeJS.ProcessEnv = {};
    for (const [name, value] of Object.entries(env)) {
        if (name.startsWith('QQBOT_') || SECRET_NAME.test(name)) {
            continue;
        }
        result[name] = value;
    }
    return result;
}

/**
 * 写进系统提示词的运行环境说明：系统和本机找得到的命令行工具。
 *
 * @param env - 环境变量，用 `PATH` 查找工具。
 * @returns 例如 `系统：Linux。可用的命令行工具：pdftotext、pandoc、python3。`。
 */
export function environmentNote(env: NodeJS.ProcessEnv): string {
    const dirs = (env.PATH ?? '').split(delimiter).filter(Boolean);
    const found = LISTED_TOOLS.filter((tool) => dirs.some((dir) => existsSync(join(dir, tool))));
    const system = process.platform === 'linux' ? 'Linux' : process.platform;
    return [
        `系统：${system}。`,
        found.length > 0 ? `可用的命令行工具：${found.join('、')}。` : '',
    ].join('');
}

/**
 * 读取人设文件。文件不存在时全部使用缺省值。
 *
 * @param path - 人设文件路径。
 * @returns 智能体的人设，以及网页上和它说话的人。
 * @throws 文件无法读取、内容不合法、仍使用已废弃的 `owner` 段或时区无效时抛出。
 */
export function loadProfile(path: string): LoadedProfile {
    let raw: unknown = {};
    try {
        raw = parse(readFileSync(path, 'utf8')) ?? {};
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw new Error(`无法读取人设文件 ${path}：${(error as Error).message}`);
        }
    }
    if (raw !== null && typeof raw === 'object' && 'owner' in raw) {
        throw new Error(
            `人设文件 ${path} 中的 owner 段已废弃：用 people 列出认识的人，用 web.person 指定` +
                '网页上说话的是谁，格式见 config/core-profile.example.yaml。',
        );
    }
    const parsed = profileSchema.safeParse(raw);
    if (!parsed.success) {
        throw new Error(`人设文件 ${path} 无效：\n${z.prettifyError(parsed.error)}`);
    }
    const profile = parsed.data;
    try {
        new Intl.DateTimeFormat('zh-CN', { timeZone: profile.timezone });
    } catch {
        throw new Error(`人设文件 ${path} 中的时区 ${profile.timezone} 无效。`);
    }
    return {
        profile: {
            name: profile.name,
            persona: profile.persona,
            timezone: profile.timezone,
        },
        webPerson: profile.people.find((person) => person.id === profile.web.person)!,
    };
}
