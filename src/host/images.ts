/**
 * 把文件库里的图片准备成交给模型的样子：长边缩到 1568 像素以内，转成 data URL。
 *
 * 缩小用本机的 ImageMagick（`magick`），结果按内容哈希缓存在文件库的 `derived/` 下，同一张图
 * 每次得到相同的字节，对话记录不变，提示词缓存照常命中。依据见
 * `docs/research/multimodal-send-2026-10-23.md` 的“缩图实测”。
 */
import { execFile } from 'node:child_process';
import { mkdir, readFile, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { FileLibrary } from '../core/files.js';
import type { ContentPart } from '../core/model.js';

/** 交给模型的图片长边上限（像素）。 */
export const MODEL_IMAGE_EDGE = 1568;
/** 小于这个字节数、并且是常见格式的图片不缩小，直接发送。 */
const SMALL_IMAGE_BYTES = 300 * 1024;
/** 模型能直接接受的格式。 */
const DIRECT_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

/** 以 Promise 形式执行外部命令。 */
const run = promisify(execFile);

/** 准备交给模型的图片。 */
export class ModelImages {
    /**
     * @param files - 文件库。
     * @param logError - 缩小失败时记录原因；失败后退回原图。
     */
    constructor(
        private readonly files: FileLibrary,
        private readonly logError: (message: string, error: unknown) => void,
    ) {}

    /**
     * 把图片部分换成 data URL。
     *
     * @param part - 图片部分。
     * @returns data URL。
     * @throws 文件不在文件库里时抛出。
     */
    async dataUrl(part: Extract<ContentPart, { type: 'image' }>): Promise<string> {
        const file = this.files.get(part.fileId);
        if (!file) {
            throw new Error(`图片 ${part.fileId} 不在文件库里。`);
        }
        const original = this.files.path(file);
        if (file.size <= SMALL_IMAGE_BYTES && DIRECT_TYPES.has(file.mime)) {
            return toDataUrl(file.mime, await readFile(original));
        }
        const jpeg = file.mime === 'image/jpeg';
        const derived = join(
            this.files.root,
            'derived',
            `${file.sha256}-${MODEL_IMAGE_EDGE}.${jpeg ? 'jpg' : 'png'}`,
        );
        if (!(await isFile(derived))) {
            try {
                await mkdir(join(this.files.root, 'derived'), { recursive: true });
                const temporary = `${derived}.${process.pid}.tmp`;
                await run('magick', [
                    `${original}[0]`,
                    '-auto-orient',
                    '-resize',
                    `${MODEL_IMAGE_EDGE}x${MODEL_IMAGE_EDGE}>`,
                    '-strip',
                    ...(jpeg ? ['-quality', '85'] : []),
                    `${jpeg ? 'jpg' : 'png'}:${temporary}`,
                ]);
                await rename(temporary, derived);
            } catch (error) {
                this.logError(`resizing image ${file.id} failed, sending the original`, error);
                return toDataUrl(file.mime, await readFile(original));
            }
        }
        return toDataUrl(jpeg ? 'image/jpeg' : 'image/png', await readFile(derived));
    }
}

/**
 * 拼成 data URL。
 *
 * @param mime - 图片类型。
 * @param bytes - 图片内容。
 * @returns data URL。
 */
function toDataUrl(mime: string, bytes: Buffer): string {
    return `data:${mime};base64,${bytes.toString('base64')}`;
}

/**
 * 判断路径是不是已有的文件。
 *
 * @param path - 路径。
 * @returns 是文件时为 true。
 */
async function isFile(path: string): Promise<boolean> {
    try {
        return (await stat(path)).isFile();
    } catch {
        return false;
    }
}
