/**
 * 评测结果的出处：代码版本和运行配置。每份快照都绑定一个提交，并记下用的是什么模型和配置，
 * 以后看快照时能知道它是在什么条件下得出的。
 *
 * 影响评测结果的代码必须先提交再评测：
 * - `src/core`、`src/host`（不含网页前端）：提示词、工具定义、主智能体循环、模型客户端；
 * - `evals/framework`、`evals/core`：评测的运行、统计方式和场景、检查项。
 *
 * 不在仓库里的本机配置（`.env.local` 中的模型、`.runtime/core/profile.yaml` 中的人设）无法用
 * 提交绑定，记在快照的运行配置里；人设全文另见快照中的系统提示词。
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

/** 影响评测结果、必须先提交的路径（git pathspec）。 */
export const TRACKED_PATHS = [
    'src/core',
    'src/host',
    ':!src/host/web/client',
    'evals/framework',
    'evals/core',
    'config/tsconfig.evals.json',
] as const;

/** 评测时的代码版本。 */
export interface CodeVersion {
    /** 完整提交号。 */
    readonly commit: string;
    /** 短提交号，用在文件名里。 */
    readonly short: string;
    /** 提交说明的第一行。 */
    readonly subject: string;
    /** 提交时间（ISO 8601）。 */
    readonly committedAt: string;
    /** {@link TRACKED_PATHS} 中未提交的修改，`git status --porcelain` 的原样输出。 */
    readonly uncommitted: readonly string[];
}

/** 评测时的运行配置。 */
export interface RunConfig {
    /** 模型。 */
    readonly model: {
        /** 模型名。 */
        readonly name: string;
        /** 服务地址，只保留协议、主机、端口和路径。 */
        readonly baseUrl: string;
        /** 单次请求的超时（毫秒）。 */
        readonly timeoutMs: number;
        /** 是否配置了 API 密钥；不记录密钥本身。 */
        readonly apiKeySet: boolean;
    };
    /** 主智能体循环的上限。 */
    readonly limits: Readonly<Record<string, number>>;
    /** 对话记录的压缩设置。 */
    readonly compaction: Readonly<Record<string, number>>;
    /** 人设。 */
    readonly profile: {
        /** 人设文件路径（相对仓库根目录）。 */
        readonly path: string;
        /** 智能体名字。 */
        readonly name: string;
        /** 时区。 */
        readonly timezone: string;
        /** 人设正文的 SHA-256，用来判断两次评测的人设是否相同。 */
        readonly personaSha256: string;
    };
    /** 网页上和它说话的人。 */
    readonly person: { readonly id: string; readonly name: string };
    /** Node.js 版本。 */
    readonly node: string;
}

/**
 * 读取当前代码版本。
 *
 * @returns 代码版本。
 * @throws 不在 git 仓库里或还没有任何提交时抛出。
 */
export function codeVersion(): CodeVersion {
    const [commit = '', short = '', committedAt = '', subject = ''] = git([
        'log',
        '-1',
        '--format=%H%n%h%n%cI%n%s',
    ]).split('\n');
    const uncommitted = git([
        'status',
        '--porcelain',
        '--untracked-files=all',
        '--',
        ...TRACKED_PATHS,
    ])
        .split('\n')
        .filter((line) => line.trim() !== '');
    return { commit, short, subject, committedAt, uncommitted };
}

/**
 * 服务地址中可以记录的部分：去掉用户名、密码和查询参数。
 *
 * @param url - 服务地址。
 * @returns 例如 `http://127.0.0.1:3425/v1`。
 */
export function safeUrl(url: string): string {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
}

/**
 * 计算文本的 SHA-256。
 *
 * @param text - 文本。
 * @returns 十六进制摘要。
 */
export function sha256(text: string): string {
    return createHash('sha256').update(text).digest('hex');
}

/**
 * 执行一条 git 命令。
 *
 * @param args - 参数。
 * @returns 去掉首尾空白的标准输出。
 */
function git(args: readonly string[]): string {
    return execFileSync('git', args, { encoding: 'utf8' }).trim();
}
