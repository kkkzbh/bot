/**
 * qqbot-core 的 HTTP 服务：在 `/agent/` 提供网页，在 `/api/agent/v1` 提供接口和 SSE 实时推送。
 *
 * 接口：
 * - `GET /status`：模型名、今日用量和上限。
 * - `GET /conversation?limit=`：网页渠道最近的对话。
 * - `POST /messages`：网页上的人发消息，请求体 `{ text, attachments?, clientMessageId }`，返回 202；
 *   `attachments` 是先上传得到的文件编号。
 * - `POST /files`：上传一个文件，请求体是文件内容，`content-type` 是文件类型，`x-file-name` 是
 *   URL 编码的文件名，返回 `{ file }`。
 * - `GET /files/:id`：读取文件库里的文件；`?download=1` 时作为附件下载。
 * - `POST /outbound/:id/ack`：页面确认一条消息已经显示。
 * - `POST /interrupt`：停止当前运行，返回 `{ interrupted }` 表示是否有运行被停止。
 * - `GET /runs?limit=&before=`：运行列表，带触发消息的正文。
 * - `GET /runs/:id`：一次运行及其步骤。
 * - `GET /tasks`：最近的任务。
 * - `GET /tasks/:id`：一个任务、它的每一轮和最近的进展。
 * - `POST /tasks/:id/stop`：停止任务当前的一轮。
 * - `GET /stream`：SSE 实时推送运行时的变化。
 *
 * 出错时返回 `{ error: { code, message } }`。
 */
import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, statSync } from 'node:fs';
import { mkdir, unlink } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod/v4';
import type { AgentRuntime, RuntimeUpdate } from '../core/runtime.js';
import { WEB_CHANNEL } from './channels/web.js';

/** 接口路径前缀。 */
const API = '/api/agent/v1';
/** 网页路径前缀。 */
const UI = '/agent';
/** JSON 请求体的最大字节数。 */
const MAX_BODY_BYTES = 64 * 1024;
/** 上传文件的最大字节数，和一次 `send` 的附件总量上限一致。 */
const MAX_UPLOAD_BYTES = 512 * 1024 * 1024;
/** 浏览器里可以直接打开的文件类型；其他类型一律作为附件下载。 */
const INLINE_TYPES = new Set([
    'image/png',
    'image/jpeg',
    'image/gif',
    'image/webp',
    'image/bmp',
    'application/pdf',
    'text/plain',
    'audio/mpeg',
    'audio/ogg',
    'audio/wav',
    'video/mp4',
]);
/** SSE 心跳间隔（毫秒），防止连接被中间代理判定空闲而断开。 */
const HEARTBEAT_MS = 25_000;

/** `POST /messages` 的请求体：消息正文、附件和客户端生成的去重编号。正文和附件至少有一样。 */
const messageBody = z
    .object({
        text: z.string().trim().max(8000),
        attachments: z.array(z.string().trim().min(1).max(40)).max(10).default([]),
        clientMessageId: z.string().trim().min(1).max(100),
    })
    .refine((body) => body.text.length > 0 || body.attachments.length > 0, {
        message: '消息正文和附件不能都为空',
    });

/** 静态文件扩展名对应的 Content-Type。 */
const CONTENT_TYPES: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
    '.json': 'application/json; charset=utf-8',
};

/** 带 HTTP 状态和错误代码的错误，由请求处理入口统一转成 JSON 错误响应。 */
class HttpError extends Error {
    /**
     * @param status - HTTP 状态码。
     * @param code - 稳定的错误代码，例如 `not_found`。
     * @param message - 给人看的错误说明。
     */
    constructor(
        readonly status: number,
        readonly code: string,
        message: string,
    ) {
        super(message);
    }
}

/** 创建 HTTP 服务需要的部件。 */
export interface HttpServerOptions {
    /** 外循环运行时。 */
    readonly runtime: AgentRuntime;
    /** 网页构建产物目录。 */
    readonly webDir: string;
    /** 记录意外错误；`HttpError` 属于正常业务错误，不会记录。 */
    readonly logError: (message: string, error: unknown) => void;
}

/**
 * 创建 HTTP 服务，并把运行时的变化转发给所有 SSE 连接。服务关闭时一并结束这些连接。
 *
 * @param options - 运行时、网页目录和错误记录函数。
 * @returns 尚未开始监听的服务。
 */
export function createHttpServer(options: HttpServerOptions): Server {
    const { runtime } = options;
    const streams = new Set<ServerResponse>();
    runtime.subscribe((update) => {
        const frame = `event: update\ndata: ${JSON.stringify(serializeUpdate(update))}\n\n`;
        for (const stream of streams) {
            stream.write(frame);
        }
    });

    const server = createServer((req, res) => {
        void handle(req, res).catch((error) => {
            if (error instanceof HttpError) {
                sendJson(res, error.status, {
                    error: { code: error.code, message: error.message },
                });
                return;
            }
            options.logError(`${req.method} ${req.url} failed`, error);
            if (!res.headersSent) {
                sendJson(res, 500, { error: { code: 'internal_error', message: '服务内部错误' } });
            } else {
                res.end();
            }
        });
    });

    /**
     * 按路径和方法分发请求。
     *
     * @param req - 请求。
     * @param res - 响应。
     * @throws `HttpError` 路径不存在、请求不合法或资源不存在时抛出。
     */
    async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
        const url = new URL(req.url ?? '/', 'http://localhost');
        const path = url.pathname;
        const method = req.method ?? 'GET';

        if (path === '/' || path === UI) {
            res.writeHead(302, { location: `${UI}/` }).end();
            return;
        }
        if (path.startsWith(`${UI}/`) && method === 'GET') {
            serveStatic(res, options.webDir, path.slice(UI.length + 1));
            return;
        }
        if (!path.startsWith(`${API}/`)) {
            throw new HttpError(404, 'not_found', '路径不存在');
        }
        const route = path.slice(API.length);

        if (method === 'GET' && route === '/status') {
            sendJson(res, 200, {
                model: runtime.model,
                usageToday: runtime.usageToday(),
                limits: runtime.limits,
            });
            return;
        }
        if (method === 'GET' && route === '/conversation') {
            const limit = boundedInt(url.searchParams.get('limit'), 100, 500);
            sendJson(res, 200, { items: runtime.conversation(WEB_CHANNEL, limit) });
            return;
        }
        if (method === 'POST' && route === '/messages') {
            const body = messageBody.safeParse(await readJson(req));
            if (!body.success) {
                throw new HttpError(400, 'invalid_body', z.prettifyError(body.error));
            }
            for (const fileId of body.data.attachments) {
                if (!runtime.files.get(fileId)) {
                    throw new HttpError(400, 'unknown_file', `文件 ${fileId} 不存在，请重新上传`);
                }
            }
            const event = runtime.receiveMessage({
                channel: WEB_CHANNEL,
                text: body.data.text,
                attachments: body.data.attachments,
                clientMessageId: body.data.clientMessageId,
            });
            sendJson(res, 202, { event });
            return;
        }
        if (method === 'POST' && route === '/files') {
            sendJson(res, 201, { file: await receiveUpload(req) });
            return;
        }
        const fileRoute = /^\/files\/([^/]+)$/.exec(route);
        if (method === 'GET' && fileRoute) {
            serveFile(res, decodeURIComponent(fileRoute[1]!), url.searchParams.has('download'));
            return;
        }
        if (method === 'GET' && route === '/tasks') {
            const limit = boundedInt(url.searchParams.get('limit'), 50, 200);
            sendJson(res, 200, { tasks: runtime.taskList(limit) });
            return;
        }
        const taskRoute = /^\/tasks\/([^/]+)$/.exec(route);
        if (method === 'GET' && taskRoute) {
            const detail = runtime.task(decodeURIComponent(taskRoute[1]!));
            if (!detail) {
                throw new HttpError(404, 'not_found', '任务不存在');
            }
            sendJson(res, 200, detail);
            return;
        }
        const stopRoute = /^\/tasks\/([^/]+)\/stop$/.exec(route);
        if (method === 'POST' && stopRoute) {
            await readJson(req);
            const id = decodeURIComponent(stopRoute[1]!);
            if (!runtime.task(id)) {
                throw new HttpError(404, 'not_found', '任务不存在');
            }
            sendJson(res, 200, { stopped: await runtime.stopTask(id) });
            return;
        }
        if (method === 'POST' && route === '/interrupt') {
            await readJson(req);
            sendJson(res, 200, { interrupted: runtime.interrupt() });
            return;
        }
        const ack = /^\/outbound\/([^/]+)\/ack$/.exec(route);
        if (method === 'POST' && ack) {
            assertSameOrigin(req);
            const outbound = runtime.confirmDelivery(decodeURIComponent(ack[1]!));
            if (!outbound) {
                throw new HttpError(404, 'not_found', '消息不存在');
            }
            sendJson(res, 200, { outbound });
            return;
        }
        if (method === 'GET' && route === '/runs') {
            const limit = boundedInt(url.searchParams.get('limit'), 50, 200);
            const runs = runtime
                .runs(limit, url.searchParams.get('before') ?? undefined)
                .map((run) => ({
                    ...run,
                    triggerText: runtime.event(run.triggerEventId)?.text ?? null,
                }));
            sendJson(res, 200, { runs });
            return;
        }
        const runDetail = /^\/runs\/([^/]+)$/.exec(route);
        if (method === 'GET' && runDetail) {
            const detail = runtime.run(decodeURIComponent(runDetail[1]!));
            if (!detail) {
                throw new HttpError(404, 'not_found', '运行记录不存在');
            }
            sendJson(res, 200, {
                ...detail,
                triggerText: runtime.event(detail.run.triggerEventId)?.text ?? null,
            });
            return;
        }
        if (method === 'GET' && route === '/stream') {
            openStream(req, res);
            return;
        }
        throw new HttpError(404, 'not_found', '接口不存在');
    }

    /**
     * 接收上传的文件：先写到文件库目录下的临时文件，再登记进文件库。
     *
     * @param req - 请求，正文是文件内容。
     * @returns 新的文件记录。
     * @throws `HttpError` 跨站请求（403）、没有文件名（400）或超过 512 MB（413）时抛出。
     */
    async function receiveUpload(req: IncomingMessage) {
        assertSameOrigin(req);
        const rawName = String(req.headers['x-file-name'] ?? '');
        let name: string;
        try {
            name = decodeURIComponent(rawName).trim();
        } catch {
            throw new HttpError(400, 'invalid_name', '文件名无效');
        }
        if (!name) {
            throw new HttpError(400, 'missing_name', '缺少文件名');
        }
        const declared = Number(req.headers['content-length'] ?? 0);
        if (declared > MAX_UPLOAD_BYTES) {
            throw new HttpError(413, 'file_too_large', '文件超过 512 MB');
        }
        const incoming = join(runtime.files.root, 'incoming');
        await mkdir(incoming, { recursive: true });
        const temporary = join(incoming, randomUUID());
        let size = 0;
        try {
            await pipeline(
                req,
                async function* (source) {
                    for await (const chunk of source) {
                        size += (chunk as Buffer).length;
                        if (size > MAX_UPLOAD_BYTES) {
                            throw new HttpError(413, 'file_too_large', '文件超过 512 MB');
                        }
                        yield chunk;
                    }
                },
                createWriteStream(temporary),
            );
            return await runtime.files.put({ path: temporary, name, source: 'upload' });
        } finally {
            await unlink(temporary).catch(() => {});
        }
    }

    /**
     * 提供文件库里的文件。所有文件都带 `CSP: sandbox` 和 `nosniff`，即使是 HTML 也不会在本站
     * 运行脚本；不在白名单里的类型一律作为附件下载。
     *
     * @param res - 响应。
     * @param id - 文件编号。
     * @param download - 是否作为附件下载。
     * @throws `HttpError` 文件不存在时抛出 404。
     */
    function serveFile(res: ServerResponse, id: string, download: boolean): void {
        const file = runtime.files.get(id);
        if (!file) {
            throw new HttpError(404, 'not_found', '文件不存在');
        }
        const inline = !download && INLINE_TYPES.has(file.mime);
        res.writeHead(200, {
            'content-type': file.mime === 'text/plain' ? 'text/plain; charset=utf-8' : file.mime,
            'content-length': file.size,
            'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
            'content-security-policy': 'sandbox',
            'x-content-type-options': 'nosniff',
            'cache-control': 'private, max-age=31536000, immutable',
        });
        createReadStream(runtime.files.path(file)).pipe(res);
    }

    /**
     * 打开一条 SSE 连接：登记到推送列表并定时发送心跳，客户端断开时清理。
     *
     * @param req - 请求，用来监听断开。
     * @param res - 响应，作为事件流持续写入。
     */
    function openStream(req: IncomingMessage, res: ServerResponse): void {
        res.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-store',
            connection: 'keep-alive',
        });
        res.write(': connected\n\n');
        streams.add(res);
        const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), HEARTBEAT_MS);
        req.on('close', () => {
            clearInterval(heartbeat);
            streams.delete(res);
        });
    }

    server.on('close', () => {
        for (const stream of streams) {
            stream.end();
        }
        streams.clear();
    });
    return server;
}

/**
 * 把运行时的变化转成推送给网页的格式。事件和发送记录包装成对话项，网页可以直接插入对话。
 *
 * @param update - 运行时的变化。
 * @returns `{ type: 'event' | 'outbound', item }` 或 `{ type: 'run', run }`。
 */
function serializeUpdate(update: RuntimeUpdate): unknown {
    switch (update.type) {
        case 'event':
            return {
                type: 'event',
                item: { type: 'event', ts: update.event.ts, event: update.event },
            };
        case 'outbound':
            return {
                type: 'outbound',
                item: {
                    type: 'outbound',
                    ts: update.outbound.createdAt,
                    outbound: update.outbound,
                },
            };
        case 'run':
            return { type: 'run', run: update.run };
        case 'task':
            return { type: 'task', task: update.task, item: update.item };
    }
}

/**
 * 读取并解析 JSON 请求体，同时检查来源和大小。
 *
 * @param req - 请求。
 * @returns 解析后的请求体。
 * @throws `HttpError` 跨站请求（403）、不是 JSON 类型（415）、过大（413）或不是合法 JSON（400）
 *   时抛出。
 */
async function readJson(req: IncomingMessage): Promise<unknown> {
    assertSameOrigin(req);
    if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) {
        throw new HttpError(415, 'unsupported_media_type', '请求体必须是 application/json');
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
        size += (chunk as Buffer).length;
        if (size > MAX_BODY_BYTES) {
            throw new HttpError(413, 'body_too_large', '请求体过大');
        }
        chunks.push(chunk as Buffer);
    }
    try {
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
        throw new HttpError(400, 'invalid_json', '请求体不是合法 JSON');
    }
}

/**
 * 拒绝其他站点页面发来的写请求。浏览器跨站 POST 一定带 Origin 头；没有 Origin 的请求来自
 * 非浏览器客户端，予以放行。
 *
 * @param req - 请求。
 * @throws `HttpError` Origin 无效或与 Host 不一致时抛出 403。
 */
function assertSameOrigin(req: IncomingMessage): void {
    const origin = req.headers.origin;
    if (!origin) {
        return;
    }
    const host = req.headers['x-forwarded-host'] ?? req.headers.host;
    let originHost: string;
    try {
        originHost = new URL(origin).host;
    } catch {
        throw new HttpError(403, 'forbidden_origin', '来源无效');
    }
    if (originHost !== host) {
        throw new HttpError(403, 'forbidden_origin', '不允许跨站请求');
    }
}

/**
 * 提供网页静态文件。
 *
 * 带扩展名的路径按文件处理，找不到返回 404；不带扩展名的路径是前端页面，统一返回
 * `index.html`。`index.html` 不缓存，其他带哈希的构建产物长期缓存。
 *
 * @param res - 响应。
 * @param root - 网页构建产物目录。
 * @param relativePath - `/agent/` 之后的路径。
 * @throws `HttpError` 路径越出目录（403）、文件不存在（404）或网页尚未构建（503）时抛出。
 */
function serveStatic(res: ServerResponse, root: string, relativePath: string): void {
    const requested = normalize(join(root, decodeURIComponent(relativePath) || 'index.html'));
    if (requested !== root && !requested.startsWith(root + sep)) {
        throw new HttpError(403, 'forbidden_path', '路径无效');
    }
    let file = requested;
    let stats = statOrNull(file);
    if (!stats?.isFile()) {
        // 未知页面交给前端处理；缺失的资源文件仍然返回 404。
        if (extname(relativePath)) {
            throw new HttpError(404, 'not_found', '文件不存在');
        }
        file = join(root, 'index.html');
        stats = statOrNull(file);
        if (!stats?.isFile()) {
            throw new HttpError(503, 'web_not_built', '网页尚未构建，请先运行 pnpm core:build');
        }
    }
    res.writeHead(200, {
        'content-type': CONTENT_TYPES[extname(file)] ?? 'application/octet-stream',
        'content-length': stats.size,
        'cache-control': file.endsWith('index.html')
            ? 'no-store'
            : 'public, max-age=31536000, immutable',
    });
    createReadStream(file).pipe(res);
}

/**
 * 读取文件信息。
 *
 * @param path - 文件路径。
 * @returns 文件信息；文件不存在或无法访问时为 null。
 */
function statOrNull(path: string) {
    try {
        return statSync(path);
    } catch {
        return null;
    }
}

/**
 * 解析分页参数这类正整数查询参数。
 *
 * @param value - 查询参数的原始值。
 * @param fallback - 缺省或不合法时的取值。
 * @param max - 上限。
 * @returns 不超过 `max` 的正整数。
 */
function boundedInt(value: string | null, fallback: number, max: number): number {
    const parsed = value === null ? fallback : Number.parseInt(value, 10);
    if (!Number.isFinite(parsed) || parsed < 1) {
        return fallback;
    }
    return Math.min(parsed, max);
}

/**
 * 发送不缓存的 JSON 响应。
 *
 * @param res - 响应。
 * @param status - HTTP 状态码。
 * @param body - 响应体。
 */
function sendJson(res: ServerResponse, status: number, body: unknown): void {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
    });
    res.end(payload);
}
