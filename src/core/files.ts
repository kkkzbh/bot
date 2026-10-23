/**
 * 文件库：对方发来的、智能体发出的、任务交付的图片和文件都存在这里。
 *
 * 内容按 SHA-256 存放在 `<根目录>/<前两位>/<哈希>`，相同内容只存一份；元数据记在存储里。
 * 对话记录、发送记录和任务交付只引用文件编号。设计见
 * `docs/research/multimodal-send-2026-10-23.md` 的“文件存在哪里，怎么维护”。
 */
import { createHash } from 'node:crypto';
import { copyFile, mkdir, open, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, resolve } from 'node:path';
import type { CoreStore, FileRecord, FileSource } from './store/types.js';

/** 文件编号的格式。 */
const FILE_ID = /^f_[0-9a-f]{8}$/;

/** 按扩展名判断的常见类型，文件头判断不出时使用。 */
const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
    '.txt': 'text/plain',
    '.md': 'text/markdown',
    '.csv': 'text/csv',
    '.json': 'application/json',
    '.html': 'text/html',
    '.htm': 'text/html',
    '.xml': 'application/xml',
    '.yaml': 'application/yaml',
    '.yml': 'application/yaml',
    '.js': 'text/javascript',
    '.ts': 'text/x-typescript',
    '.py': 'text/x-python',
    '.svg': 'image/svg+xml',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.doc': 'application/msword',
    '.xls': 'application/vnd.ms-excel',
    '.ppt': 'application/vnd.ms-powerpoint',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg',
    '.mp4': 'video/mp4',
};

/** 文件头和对应的类型。 */
const SIGNATURES: readonly { readonly bytes: readonly number[]; readonly mime: string }[] = [
    { bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], mime: 'image/png' },
    { bytes: [0xff, 0xd8, 0xff], mime: 'image/jpeg' },
    { bytes: [0x47, 0x49, 0x46, 0x38], mime: 'image/gif' },
    { bytes: [0x42, 0x4d], mime: 'image/bmp' },
    { bytes: [0x25, 0x50, 0x44, 0x46, 0x2d], mime: 'application/pdf' },
    { bytes: [0x1f, 0x8b], mime: 'application/gzip' },
];

/** 登记文件的输入：内容和路径二选一。 */
export interface FileInput {
    /** 文件名；有路径时缺省取路径的文件名。 */
    readonly name?: string;
    /** 文件内容。 */
    readonly bytes?: Uint8Array;
    /** 已有文件的路径，内容从这里复制。 */
    readonly path?: string;
    /** 进入文件库的途径。 */
    readonly source: FileSource;
}

/** 文件库：按内容存放文件，元数据记在存储里。 */
export class FileLibrary {
    /**
     * @param store - 记录文件元数据的存储。
     * @param root - 存放内容的目录。
     * @param now - 取当前时间。
     */
    constructor(
        private readonly store: CoreStore,
        readonly root: string,
        private readonly now: () => number = Date.now,
    ) {}

    /**
     * 登记一个文件：内容写进文件库（已有相同内容时不重复写），再记一条元数据。同样的内容和
     * 名字已经登记过时直接返回原来的记录，同一个文件反复查看、发送时编号不变。
     *
     * @param input - 内容或路径、名字和来源。
     * @returns 文件记录。
     * @throws 既没有内容也没有路径，或路径不是文件时抛出。
     */
    async put(input: FileInput): Promise<FileRecord> {
        let bytes: Uint8Array;
        let name = input.name;
        if (input.bytes) {
            bytes = input.bytes;
        } else if (input.path) {
            const info = await stat(input.path);
            if (!info.isFile()) {
                throw new Error(`${input.path} 不是文件。`);
            }
            bytes = await readFile(input.path);
            name ??= basename(input.path);
        } else {
            throw new Error('登记文件需要内容或路径。');
        }
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        const target = this.blobPath(sha256);
        if (!(await exists(target))) {
            await mkdir(join(this.root, sha256.slice(0, 2)), { recursive: true });
            const temporary = `${target}.${process.pid}.tmp`;
            if (input.path && !input.bytes) {
                await copyFile(input.path, temporary);
            } else {
                await writeFile(temporary, bytes);
            }
            await rename(temporary, target);
        }
        const safeName = cleanName(name ?? 'file');
        const existing = this.store.findFile(sha256, safeName);
        if (existing) {
            return existing;
        }
        return this.store.saveFile(
            {
                sha256,
                name: safeName,
                mime: detectMime(bytes, safeName),
                size: bytes.byteLength,
                source: input.source,
            },
            this.now(),
        );
    }

    /**
     * 按编号读取文件记录。
     *
     * @param id - 文件编号。
     * @returns 文件记录；不存在时为 null。
     */
    get(id: string): FileRecord | null {
        return this.store.getFile(id);
    }

    /**
     * 文件内容在磁盘上的位置。
     *
     * @param file - 文件记录。
     * @returns 绝对路径。
     */
    path(file: Pick<FileRecord, 'sha256'>): string {
        return this.blobPath(file.sha256);
    }

    /**
     * 读出文件内容。
     *
     * @param file - 文件记录。
     * @returns 内容。
     */
    read(file: Pick<FileRecord, 'sha256'>): Promise<Buffer> {
        return readFile(this.blobPath(file.sha256));
    }

    /**
     * 解析模型给出的文件引用：文件编号直接查文件库；路径（相对工作区或绝对路径）登记进
     * 文件库后返回新记录。
     *
     * @param ref - 文件编号或路径。
     * @param workspace - 相对路径的起点。
     * @returns 文件记录。
     * @throws 编号不存在、路径不存在或不是文件时抛出，消息直接交给模型。
     */
    async resolve(ref: string, workspace: string): Promise<FileRecord> {
        const trimmed = ref.trim();
        if (FILE_ID.test(trimmed)) {
            const file = this.get(trimmed);
            if (!file) {
                throw new Error(`文件库里没有 ${trimmed}。`);
            }
            return file;
        }
        const path = isAbsolute(trimmed) ? trimmed : resolve(workspace, trimmed);
        let info;
        try {
            info = await stat(path);
        } catch {
            throw new Error(`找不到文件 ${trimmed}。`);
        }
        if (!info.isFile()) {
            throw new Error(`${trimmed} 不是文件。`);
        }
        return this.put({ path, source: 'workspace' });
    }

    /**
     * 内容的存放位置。
     *
     * @param sha256 - 内容哈希。
     * @returns 绝对路径。
     */
    private blobPath(sha256: string): string {
        return join(this.root, sha256.slice(0, 2), sha256);
    }
}

/**
 * 判断一个引用是不是文件编号。
 *
 * @param ref - 模型给出的引用。
 * @returns 形如 `f_3a9c51d2` 时为 true。
 */
export function isFileId(ref: string): boolean {
    return FILE_ID.test(ref.trim());
}

/**
 * 判断文件类型：先看文件头，再看扩展名。
 *
 * @param bytes - 文件内容，只用开头几十个字节。
 * @param name - 文件名。
 * @returns MIME 类型。
 */
export function detectMime(bytes: Uint8Array, name: string): string {
    for (const signature of SIGNATURES) {
        if (signature.bytes.every((byte, index) => bytes[index] === byte)) {
            return signature.mime;
        }
    }
    if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') {
        return 'image/webp';
    }
    const extension = extname(name).toLowerCase();
    if (bytes[0] === 0x50 && bytes[1] === 0x4b && MIME_BY_EXTENSION[extension]) {
        // docx、xlsx、pptx 都是 zip，按扩展名区分。
        return MIME_BY_EXTENSION[extension]!;
    }
    if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
        return 'application/zip';
    }
    return MIME_BY_EXTENSION[extension] ?? 'application/octet-stream';
}

/**
 * 读出一段 ASCII 文字，用于判断文件头。
 *
 * @param bytes - 内容。
 * @param start - 起始位置。
 * @param end - 结束位置（不含）。
 * @returns 对应的文字。
 */
function ascii(bytes: Uint8Array, start: number, end: number): string {
    return String.fromCharCode(...bytes.subarray(start, end));
}

/**
 * 清理文件名：去掉目录和控制字符，限制长度。
 *
 * @param name - 原始文件名。
 * @returns 可以安全显示和下载的文件名；清理后为空时为 `file`。
 */
function cleanName(name: string): string {
    const cleaned = basename(name.replaceAll('\\', '/'))
        .replace(/[\u0000-\u001f\u007f]/g, '')
        .trim()
        .slice(0, 200);
    return cleaned || 'file';
}

/**
 * 判断路径是否存在。
 *
 * @param path - 路径。
 * @returns 存在时为 true。
 */
async function exists(path: string): Promise<boolean> {
    try {
        const handle = await open(path, 'r');
        await handle.close();
        return true;
    } catch {
        return false;
    }
}
