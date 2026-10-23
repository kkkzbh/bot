/**
 * 读取宿主配置：环境变量决定端口、数据目录、模型和各项上限，人设文件决定智能体是谁。
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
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
    QQBOT_CORE_MAX_STEPS: integer(8),
    QQBOT_CORE_MAX_OUTPUT_TOKENS: integer(2048),
    QQBOT_CORE_RUN_TOKEN_LIMIT: integer(80_000),
    QQBOT_CORE_DAILY_TOKEN_LIMIT: integer(2_000_000),
    QQBOT_CORE_COMPACT_TOKENS: integer(24_000),
    QQBOT_CORE_COMPACT_KEEP_TOKENS: integer(6_000),
});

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
