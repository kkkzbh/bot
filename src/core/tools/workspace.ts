/**
 * 外循环自己动手的工具：`read`、`bash`、`edit`、`write`，照 Pi 的默认组合。
 *
 * 相对路径以这个人的工作区为起点；外循环不用沙箱，绝对路径也可以访问。几条命令能做完的事
 * 外循环自己做，要长时间运行或反复调试的活派任务。设计见
 * `docs/research/task-delegation-2026-10-23.md` 的“外循环自己的工具”。
 */
import { spawn } from 'node:child_process';
import { copyFile, mkdir, open, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod/v4';
import { formatBytes } from '../agent/transcript.js';
import { detectMime, isFileId } from '../files.js';
import type { FileRecord } from '../store/types.js';
import { defineTool, type AgentTool, type ToolContext } from './registry.js';

/** `read` 一次最多返回的行数。 */
const MAX_READ_LINES = 2000;
/** `read` 和 `bash` 一次最多返回的字节数。 */
const MAX_OUTPUT_BYTES = 50 * 1024;
/** `write` 一次最多写入的字符数。 */
const MAX_WRITE_LENGTH = 1_000_000;
/** `bash` 的缺省超时（秒）。 */
const DEFAULT_TIMEOUT_SECONDS = 120;
/** `bash` 的最长超时（秒）。 */
const MAX_TIMEOUT_SECONDS = 600;
/** 判断文本文件时读取的开头字节数。 */
const SNIFF_BYTES = 8192;

/** 工作区工具的配置。 */
export interface WorkspaceToolOptions {
    /** `bash` 使用的环境变量，已经去掉密钥。 */
    readonly shellEnv: NodeJS.ProcessEnv;
}

/**
 * 创建工作区工具。
 *
 * @param options - `bash` 的环境变量。
 * @returns `read`、`bash`、`edit`、`write` 四个工具。
 */
export function workspaceTools(options: WorkspaceToolOptions): AgentTool<any>[] {
    return [readTool, bashTool(options.shellEnv), editTool, writeTool];
}

/**
 * `read`：读文本、看图片、列目录。
 *
 * - 文本按行读，最多 2000 行或 50 KB，结果里写明怎么接着读；
 * - 图片登记进文件库，作为图片交给模型，由宿主缩小到长边 1568 像素；
 * - 文件编号也可以读：图片直接看，文本直接读，其他文件复制到工作区的 `files/` 下并告诉模型
 *   路径，由它用 bash 转换；
 * - PDF、Word 等文档不在这里转换，和 Pi 一样交给 bash。
 */
const readTool = defineTool({
    name: 'read',
    description:
        '读取文件。文本按行返回，超出上限时用 offset、limit 接着读；图片直接给你看；目录列出内容。PDF、Word 等文档请用 bash 转换（如 pdftotext、pandoc）后再读。file 可以是路径（相对工作区）或文件编号。',
    parameters: z.object({
        file: z.string().trim().min(1).max(1000).describe('路径或文件编号'),
        offset: z.number().int().min(1).optional().describe('从第几行开始，从 1 开始'),
        limit: z.number().int().min(1).max(MAX_READ_LINES).optional().describe('最多读几行'),
    }),
    async execute({ file, offset, limit }, context) {
        if (isFileId(file)) {
            return readLibraryFile(file, offset, limit, context);
        }
        const path = workspacePath(file, context);
        let info;
        try {
            info = await stat(path);
        } catch {
            throw new Error(`找不到 ${file}。`);
        }
        if (info.isDirectory()) {
            return { content: await listDirectory(path) };
        }
        const head = await readHead(path);
        const mime = detectMime(head, path);
        if (mime.startsWith('image/') && mime !== 'image/svg+xml') {
            const record = await context.files.put({ path, source: 'workspace' });
            return imageOutcome(record);
        }
        if (!isTextual(mime, head)) {
            return {
                content: `${file} 是二进制文件（${mime}，${formatBytes(info.size)}），不能直接读。请用 bash 转换，例如 pdftotext、pandoc、libreoffice --convert-to。`,
            };
        }
        return { content: sliceLines(await readFile(path, 'utf8'), offset, limit) };
    },
});

/**
 * 读文件库里的文件。
 *
 * @param id - 文件编号。
 * @param offset - 从第几行开始。
 * @param limit - 最多读几行。
 * @param context - 工具环境。
 * @returns 图片、文本，或者复制到工作区后的路径说明。
 * @throws 编号不存在时抛出。
 */
async function readLibraryFile(
    id: string,
    offset: number | undefined,
    limit: number | undefined,
    context: ToolContext,
) {
    const record = context.files.get(id);
    if (!record) {
        throw new Error(`文件库里没有 ${id}。`);
    }
    if (record.mime.startsWith('image/') && record.mime !== 'image/svg+xml') {
        return imageOutcome(record);
    }
    const bytes = await context.files.read(record);
    if (isTextual(record.mime, bytes.subarray(0, SNIFF_BYTES))) {
        return { content: sliceLines(bytes.toString('utf8'), offset, limit) };
    }
    const target = join(context.workspace, 'files', `${record.id}-${record.name}`);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(context.files.path(record), target);
    return {
        content: `${record.name} 是 ${record.mime}（${formatBytes(record.size)}），已复制到 ${target}。请用 bash 转换后再读，例如 pdftotext、pandoc、libreoffice --convert-to。`,
    };
}

/**
 * 图片的工具结果。
 *
 * @param record - 文件库里的图片。
 * @returns 一行说明加上图片。
 */
function imageOutcome(record: FileRecord) {
    return {
        content: `图片 ${record.id}，${record.name}，${formatBytes(record.size)}。`,
        images: [{ type: 'image' as const, fileId: record.id, mime: record.mime }],
    };
}

/**
 * `bash`：在工作区里执行命令。
 *
 * 输出合并标准输出和错误输出，超过 2000 行或 50 KB 时只保留最后一段，完整输出存到工作区的
 * `.outputs/` 里。缺省超时 120 秒，最长 10 分钟；超时或本轮被停止时结束整个进程组。环境变量
 * 由宿主提供，已经去掉密钥。
 *
 * @param shellEnv - 命令使用的环境变量。
 * @returns 工具。
 */
function bashTool(shellEnv: NodeJS.ProcessEnv) {
    return defineTool({
        name: 'bash',
        description: `在工作区里执行 bash 命令，返回输出和退出码。输出过长时只保留最后一段，完整输出存到文件。缺省超时 ${DEFAULT_TIMEOUT_SECONDS} 秒，最长 ${MAX_TIMEOUT_SECONDS} 秒；更久的活请派任务。`,
        parameters: z.object({
            command: z.string().trim().min(1).max(20_000).describe('要执行的命令'),
            timeout: z
                .number()
                .int()
                .min(1)
                .max(MAX_TIMEOUT_SECONDS)
                .optional()
                .describe(`超时秒数，缺省 ${DEFAULT_TIMEOUT_SECONDS}`),
        }),
        async execute({ command, timeout }, context) {
            await mkdir(context.workspace, { recursive: true });
            const result = await runShell(
                command,
                context.workspace,
                shellEnv,
                (timeout ?? DEFAULT_TIMEOUT_SECONDS) * 1000,
                context.signal,
            );
            const notes: string[] = [];
            let output = result.output;
            if (
                Buffer.byteLength(output) > MAX_OUTPUT_BYTES ||
                countLines(output) > MAX_READ_LINES
            ) {
                const saved = join(context.workspace, '.outputs', `bash-${context.now()}.log`);
                await mkdir(dirname(saved), { recursive: true });
                await writeFile(saved, output);
                output = tail(output);
                notes.push(`输出太长，只保留最后一段，完整输出在 ${saved}`);
            }
            if (result.timedOut) {
                notes.push(`超过 ${timeout ?? DEFAULT_TIMEOUT_SECONDS} 秒，已结束`);
            }
            if (result.aborted) {
                notes.push('本轮被停止，命令已结束');
            }
            notes.push(
                `退出码 ${result.exitCode ?? '无'}，用时 ${(result.durationMs / 1000).toFixed(1)} 秒`,
            );
            return { content: `${output.trimEnd()}\n[${notes.join('；')}]`.trimStart() };
        },
    });
}

/** `edit`：精确替换，照 Pi。每个 `oldText` 在原文件里必须唯一、互不重叠。 */
const editTool = defineTool({
    name: 'edit',
    description:
        '用精确替换修改一个文本文件。每个 oldText 必须在原文件里只出现一次，几处修改互不重叠；相邻的改动合成一处。',
    parameters: z.object({
        file: z.string().trim().min(1).max(1000).describe('路径'),
        edits: z
            .array(
                z.object({
                    oldText: z.string().min(1).describe('原文，必须唯一'),
                    newText: z.string().describe('替换成的内容'),
                }),
            )
            .min(1)
            .max(50)
            .describe('要做的替换'),
    }),
    async execute({ file, edits }, context) {
        const path = workspacePath(file, context);
        let original;
        try {
            original = await readFile(path, 'utf8');
        } catch {
            throw new Error(`找不到 ${file}。`);
        }
        const ranges = edits.map((edit, index) => {
            const start = original.indexOf(edit.oldText);
            if (start < 0) {
                throw new Error(`第 ${index + 1} 处的 oldText 在文件里找不到。`);
            }
            if (original.indexOf(edit.oldText, start + 1) >= 0) {
                throw new Error(`第 ${index + 1} 处的 oldText 出现了不止一次，请多带一些上下文。`);
            }
            return { start, end: start + edit.oldText.length, text: edit.newText, index };
        });
        ranges.sort((left, right) => left.start - right.start);
        for (let index = 1; index < ranges.length; index += 1) {
            if (ranges[index]!.start < ranges[index - 1]!.end) {
                throw new Error(
                    `第 ${ranges[index - 1]!.index + 1} 处和第 ${ranges[index]!.index + 1} 处重叠，请合成一处。`,
                );
            }
        }
        let next = '';
        let cursor = 0;
        for (const range of ranges) {
            next += original.slice(cursor, range.start) + range.text;
            cursor = range.end;
        }
        next += original.slice(cursor);
        await writeFile(path, next);
        return { content: `已修改 ${file}，${edits.length} 处。` };
    },
});

/** `write`：写文本文件，没有就创建，有就覆盖，自动建目录。 */
const writeTool = defineTool({
    name: 'write',
    description: '写一个文本文件：不存在就创建，存在就覆盖，目录会自动创建。写完可以用 send 发出。',
    parameters: z.object({
        file: z.string().trim().min(1).max(1000).describe('路径'),
        content: z.string().max(MAX_WRITE_LENGTH).describe('文件内容'),
    }),
    async execute({ file, content }, context) {
        const path = workspacePath(file, context);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, content);
        return { content: `已写入 ${path}（${formatBytes(Buffer.byteLength(content))}）。` };
    },
});

/**
 * 把路径解析成绝对路径。
 *
 * @param file - 模型给出的路径。
 * @param context - 提供工作区目录。
 * @returns 绝对路径。
 */
function workspacePath(file: string, context: ToolContext): string {
    return isAbsolute(file) ? file : resolve(context.workspace, file);
}

/**
 * 读文件开头一段，用于判断类型。
 *
 * @param path - 文件路径。
 * @returns 开头最多 8 KB。
 */
async function readHead(path: string): Promise<Buffer> {
    const handle = await open(path, 'r');
    try {
        const buffer = Buffer.alloc(SNIFF_BYTES);
        const { bytesRead } = await handle.read(buffer, 0, SNIFF_BYTES, 0);
        return buffer.subarray(0, bytesRead);
    } finally {
        await handle.close();
    }
}

/**
 * 判断文件能不能当作文本直接读：类型是文本类的，或者类型不明但内容像文本。PDF、Office
 * 文档等已知的二进制类型即使开头是 ASCII 也不当作文本。
 *
 * @param mime - 文件类型。
 * @param head - 文件开头一段。
 * @returns 可以当作文本读时为 true。
 */
function isTextual(mime: string, head: Uint8Array): boolean {
    const textType =
        mime.startsWith('text/') ||
        ['application/json', 'application/xml', 'application/yaml', 'image/svg+xml'].includes(mime);
    if (textType) {
        return looksLikeText(head);
    }
    return mime === 'application/octet-stream' && looksLikeText(head);
}

/**
 * 粗略判断内容是不是文本：没有 NUL 字节，并且能按 UTF-8 解码。
 *
 * @param head - 文件开头一段。
 * @returns 是文本时为 true。
 */
function looksLikeText(head: Uint8Array): boolean {
    if (head.includes(0)) {
        return false;
    }
    try {
        new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: true });
        return true;
    } catch {
        return false;
    }
}

/**
 * 按行截取文本，并写明怎么接着读。
 *
 * @param text - 全文。
 * @param offset - 从第几行开始，从 1 开始。
 * @param limit - 最多几行。
 * @returns 截取的内容；有剩余时末尾附上说明。
 */
function sliceLines(text: string, offset = 1, limit = MAX_READ_LINES): string {
    const lines = text.split('\n');
    const start = Math.min(offset - 1, lines.length);
    let end = Math.min(start + limit, lines.length);
    let chunk = lines.slice(start, end).join('\n');
    while (Buffer.byteLength(chunk) > MAX_OUTPUT_BYTES && end > start + 1) {
        end = start + Math.floor((end - start) / 2);
        chunk = lines.slice(start, end).join('\n');
    }
    if (end < lines.length) {
        chunk += `\n\n[第 ${start + 1}–${end} 行，共 ${lines.length} 行。接着读用 offset=${end + 1}。]`;
    }
    return chunk || '（空文件）';
}

/**
 * 列出目录内容。
 *
 * @param path - 目录。
 * @returns 每项一行，目录名后加 `/`，文件带大小；最多 200 项。
 */
async function listDirectory(path: string): Promise<string> {
    const entries = await readdir(path, { withFileTypes: true });
    const lines: string[] = [];
    for (const entry of entries.slice(0, 200)) {
        if (entry.isDirectory()) {
            lines.push(`${entry.name}/`);
        } else {
            const info = await stat(join(path, entry.name)).catch(() => null);
            lines.push(`${entry.name}${info ? `  ${formatBytes(info.size)}` : ''}`);
        }
    }
    if (entries.length > 200) {
        lines.push(`……共 ${entries.length} 项，只列出前 200 项`);
    }
    return lines.length > 0 ? `${path}：\n${lines.join('\n')}` : `${path} 是空目录。`;
}

/** 一条命令的执行结果。 */
interface ShellResult {
    /** 合并的标准输出和错误输出。 */
    readonly output: string;
    /** 退出码；被信号结束时为 null。 */
    readonly exitCode: number | null;
    /** 是否超时。 */
    readonly timedOut: boolean;
    /** 是否因为本轮被停止而结束。 */
    readonly aborted: boolean;
    /** 用时（毫秒）。 */
    readonly durationMs: number;
}

/**
 * 执行一条 bash 命令。命令在独立的进程组里运行，超时或取消时结束整个进程组。
 *
 * @param command - 命令。
 * @param cwd - 工作目录。
 * @param env - 环境变量。
 * @param timeoutMs - 超时（毫秒）。
 * @param signal - 取消信号。
 * @returns 执行结果。
 */
function runShell(
    command: string,
    cwd: string,
    env: NodeJS.ProcessEnv,
    timeoutMs: number,
    signal: AbortSignal,
): Promise<ShellResult> {
    const startedAt = Date.now();
    return new Promise((resolvePromise) => {
        const child = spawn('bash', ['-lc', command], {
            cwd,
            env,
            detached: true,
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        const chunks: Buffer[] = [];
        let timedOut = false;
        let aborted = false;
        /** 结束整个进程组。 */
        const killGroup = (): void => {
            try {
                if (child.pid) {
                    process.kill(-child.pid, 'SIGKILL');
                }
            } catch {
                // 进程已经结束。
            }
        };
        const timer = setTimeout(() => {
            timedOut = true;
            killGroup();
        }, timeoutMs);
        /** 本轮被停止时结束命令。 */
        const onAbort = (): void => {
            aborted = true;
            killGroup();
        };
        signal.addEventListener('abort', onAbort, { once: true });
        child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
        child.stderr.on('data', (chunk: Buffer) => chunks.push(chunk));
        /** 收尾并返回结果。 */
        const finish = (exitCode: number | null, extra = ''): void => {
            clearTimeout(timer);
            signal.removeEventListener('abort', onAbort);
            resolvePromise({
                output: Buffer.concat(chunks).toString('utf8') + extra,
                exitCode,
                timedOut,
                aborted,
                durationMs: Date.now() - startedAt,
            });
        };
        child.on('error', (error) => finish(null, `无法启动 bash：${error.message}`));
        child.on('close', (code) => finish(code));
    });
}

/**
 * 统计行数。
 *
 * @param text - 文本。
 * @returns 行数。
 */
function countLines(text: string): number {
    let count = 1;
    for (const char of text) {
        if (char === '\n') {
            count += 1;
        }
    }
    return count;
}

/**
 * 保留输出的最后一段，不超过 2000 行和 50 KB。
 *
 * @param text - 完整输出。
 * @returns 最后一段，开头注明省略。
 */
function tail(text: string): string {
    let lines = text.split('\n').slice(-MAX_READ_LINES);
    while (Buffer.byteLength(lines.join('\n')) > MAX_OUTPUT_BYTES && lines.length > 1) {
        lines = lines.slice(Math.ceil(lines.length / 10));
    }
    return `……（前面省略）\n${lines.join('\n')}`;
}
