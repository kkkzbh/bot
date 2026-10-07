import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const NTE_ASSET_BASE = 'https://webstatic.tajiduo.com/bbs/yh-game-records-web-source';
export const NTE_IMAGE_HOSTS: readonly string[] = ['webstatic.tajiduo.com', 'bbs-upload.tajiduo.com', 'yh.wanmei.com'];

const ASSET_PATHS = {
  avatar: (id: string) => `avatar/square/${id}.PNG`,
  characterDetail: (id: string) => `character/detail/${id}.png`,
  element: (id: string) => `character/element/${id}.PNG`,
  group: (id: string) => `character/group/${id}.PNG`,
  fork: (id: string) => `character/fork/${id}.png`,
  property: (id: string) => `character/property/${id}.png`,
  skill: (id: string) => `character/skill/${id}.png`,
  citySkill: (id: string) => `character/city_skill/${id}.png`,
  drive: (id: string) => `character/suit/drive/${id}.png`,
  area: (id: string) => `area/wide/${id}.png`,
  achievement: (id: string) => `achievement/${id}.png`,
  realestate: (id: string) => `realestate/detail/${id}.png`,
  vehicle: (id: string) => `verhicle/wide/${id}.png`,
} as const;

export type NteAssetKind = keyof typeof ASSET_PATHS;
export type NteImageMime = 'image/png' | 'image/jpeg' | 'image/webp';

const ASSET_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/u;
const MAX_URL_LENGTH = 2048;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** Builds an official game-record asset URL from a provider-supplied object ID; returns null when the ID is absent or not a plain identifier. */
export function nteAssetUrl(kind: NteAssetKind, id: unknown): string | null {
  const value = typeof id === 'number' && Number.isSafeInteger(id) ? String(id) : typeof id === 'string' ? id.trim() : '';
  if (!ASSET_ID.test(value)) return null;
  return `${NTE_ASSET_BASE}/${ASSET_PATHS[kind](value)}`;
}

export class NteAssetError extends Error {
  constructor(readonly stage: NteAssetFailureStage, message: string, readonly status?: number) {
    super(message);
    this.name = 'NteAssetError';
  }
}

export type NteAssetFailureStage = 'url' | 'request' | 'timeout' | 'redirect' | 'status' | 'size' | 'type';

/** Accepts only HTTPS image URLs on the official NTE hosts, without credentials, custom ports or encoded path traversal. */
export function parseNteImageUrl(raw: string): URL {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_URL_LENGTH) throw new NteAssetError('url', '图片地址为空或过长');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new NteAssetError('url', '图片地址无法解析');
  }
  if (url.protocol !== 'https:') throw new NteAssetError('url', `图片地址协议不受支持：${url.protocol}`);
  if (url.username || url.password) throw new NteAssetError('url', '图片地址不得包含账号信息');
  if (url.port) throw new NteAssetError('url', '图片地址不得指定端口');
  if (!NTE_IMAGE_HOSTS.includes(url.hostname)) throw new NteAssetError('url', `图片主机不在官方白名单：${url.hostname}`);
  if (/%(?:2e|2f|5c|00)/iu.test(url.pathname) || url.pathname.includes('\\')) throw new NteAssetError('url', '图片路径包含编码的分隔符');
  if (url.hostname === 'webstatic.tajiduo.com' && !url.pathname.startsWith('/bbs/')) throw new NteAssetError('url', '图片路径不在官方静态资源目录');
  url.hash = '';
  return url;
}

export function detectImageMime(bytes: Uint8Array): NteImageMime | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

function ascii(bytes: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...bytes.subarray(start, end));
}

export interface NteAssetFailure {
  stage: NteAssetFailureStage;
  message: string;
  status?: number;
}

export type NteAssetResult =
  | { ok: true; url: string; mime: NteImageMime; dataUri: string; bytes: number }
  | { ok: false; url: string; failure: NteAssetFailure };

export interface NteAssetCacheOptions {
  cacheDir: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  /** How long a failed fetch is remembered before it is retried. */
  failureTtlMs?: number;
  concurrency?: number;
  now?: () => number;
  logger?: { warn(message: string): void };
}

const MAX_REMEMBERED_FAILURES = 512;

export class NteAssetCache {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly maxRedirects: number;
  private readonly failureTtlMs: number;
  private readonly concurrency: number;
  private readonly now: () => number;
  private readonly inflight = new Map<string, Promise<NteAssetResult>>();
  private readonly failures = new Map<string, { until: number; failure: NteAssetFailure }>();

  constructor(private readonly options: NteAssetCacheOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 8_000;
    this.maxBytes = options.maxBytes ?? 6 * 1024 * 1024;
    this.maxRedirects = options.maxRedirects ?? 3;
    this.failureTtlMs = options.failureTtlMs ?? 10 * 60_000;
    this.concurrency = Math.max(1, options.concurrency ?? 6);
    this.now = options.now ?? Date.now;
  }

  async loadMany(urls: Iterable<string>): Promise<Map<string, NteAssetResult>> {
    const unique = [...new Set(urls)];
    const results = new Map<string, NteAssetResult>();
    let cursor = 0;
    const worker = async () => {
      while (cursor < unique.length) {
        const url = unique[cursor++];
        results.set(url, await this.load(url));
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.concurrency, unique.length) }, worker));
    return results;
  }

  load(raw: string): Promise<NteAssetResult> {
    let url: URL;
    try {
      url = parseNteImageUrl(raw);
    } catch (error) {
      return Promise.resolve(this.failed(raw, error));
    }
    const key = url.href;
    const remembered = this.failures.get(key);
    if (remembered && remembered.until > this.now()) return Promise.resolve({ ok: false, url: key, failure: remembered.failure });
    const pending = this.inflight.get(key);
    if (pending) return pending;
    const task = this.resolve(url).finally(() => this.inflight.delete(key));
    this.inflight.set(key, task);
    return task;
  }

  private async resolve(url: URL): Promise<NteAssetResult> {
    const file = join(this.options.cacheDir, `${createHash('sha256').update(url.href).digest('hex')}.img`);
    const cached = await readFile(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (cached) {
      const mime = detectImageMime(cached);
      if (mime && cached.length <= this.maxBytes) return success(url.href, mime, cached);
      this.options.logger?.warn(`NTE asset cache entry rejected (${mime ? 'size' : 'magic'}): ${url.href}`);
      await rm(file, { force: true });
    }
    let bytes: Buffer;
    let mime: NteImageMime;
    try {
      ({ bytes, mime } = await this.download(url));
    } catch (error) {
      const result = this.failed(url.href, error);
      if (!result.ok) {
        if (this.failures.size >= MAX_REMEMBERED_FAILURES) this.failures.delete(this.failures.keys().next().value!);
        this.failures.set(url.href, { until: this.now() + this.failureTtlMs, failure: result.failure });
        this.options.logger?.warn(`NTE asset unavailable: stage=${result.failure.stage}${result.failure.status === undefined ? '' : ` status=${result.failure.status}`} url=${url.href} ${result.failure.message}`);
      }
      return result;
    }
    await this.store(file, bytes);
    return success(url.href, mime, bytes);
  }

  private async download(origin: URL): Promise<{ bytes: Buffer; mime: NteImageMime }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      let current = origin;
      for (let redirects = 0; ; redirects++) {
        let response: Response;
        try {
          response = await this.fetchImpl(current.href, {
            redirect: 'manual',
            signal: controller.signal,
            headers: { accept: 'image/png,image/jpeg,image/webp' },
          });
        } catch (error) {
          throw controller.signal.aborted ? new NteAssetError('timeout', `图片请求超过 ${this.timeoutMs}ms`) : new NteAssetError('request', `图片请求失败：${errorName(error)}`);
        }
        if (response.type === 'opaqueredirect') throw new NteAssetError('redirect', '图片地址发生不可检查的重定向');
        if (REDIRECT_STATUSES.has(response.status)) {
          await response.body?.cancel();
          if (redirects >= this.maxRedirects) throw new NteAssetError('redirect', '图片重定向次数过多', response.status);
          const location = response.headers.get('location');
          if (!location) throw new NteAssetError('redirect', '图片重定向缺少目标地址', response.status);
          let next: URL;
          try {
            next = parseNteImageUrl(new URL(location, current).href);
          } catch {
            throw new NteAssetError('redirect', '图片重定向目标不受信任', response.status);
          }
          if (next.origin !== origin.origin) throw new NteAssetError('redirect', `图片重定向到其他来源：${next.hostname}`, response.status);
          current = next;
          continue;
        }
        if (response.status !== 200) {
          await response.body?.cancel();
          throw new NteAssetError('status', `图片服务返回 HTTP ${response.status}`, response.status);
        }
        const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
        if (contentType && !contentType.startsWith('image/') && contentType !== 'application/octet-stream') {
          await response.body?.cancel();
          throw new NteAssetError('type', `图片响应类型不是图片：${contentType}`, response.status);
        }
        const declared = Number(response.headers.get('content-length'));
        if (Number.isFinite(declared) && declared > this.maxBytes) {
          await response.body?.cancel();
          throw new NteAssetError('size', `图片超过 ${this.maxBytes} 字节`, response.status);
        }
        const bytes = await this.readBounded(response, controller.signal);
        const mime = detectImageMime(bytes);
        if (!mime) throw new NteAssetError('type', '图片内容不是 PNG、JPEG 或 WebP', response.status);
        return { bytes, mime };
      }
    } finally {
      clearTimeout(timer);
    }
  }

  private async readBounded(response: Response, signal: AbortSignal): Promise<Buffer> {
    if (!response.body) return Buffer.alloc(0);
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > this.maxBytes) {
          await reader.cancel();
          throw new NteAssetError('size', `图片超过 ${this.maxBytes} 字节`, response.status);
        }
        chunks.push(value);
      }
    } catch (error) {
      if (error instanceof NteAssetError) throw error;
      throw signal.aborted ? new NteAssetError('timeout', `图片下载超过 ${this.timeoutMs}ms`) : new NteAssetError('request', `图片下载中断：${errorName(error)}`);
    }
    return Buffer.concat(chunks, total);
  }

  private async store(file: string, bytes: Buffer): Promise<void> {
    const temp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await mkdir(this.options.cacheDir, { recursive: true });
      await writeFile(temp, bytes, { flag: 'wx' });
      await rename(temp, file);
    } catch (error) {
      await rm(temp, { force: true });
      this.options.logger?.warn(`NTE asset cache write failed: ${errorName(error)} ${file}`);
    }
  }

  private failed(url: string, error: unknown): NteAssetResult {
    if (error instanceof NteAssetError) return { ok: false, url, failure: { stage: error.stage, message: error.message, ...(error.status === undefined ? {} : { status: error.status }) } };
    throw error;
  }
}

function success(url: string, mime: NteImageMime, bytes: Buffer): NteAssetResult {
  return { ok: true, url, mime, bytes: bytes.length, dataUri: `data:${mime};base64,${bytes.toString('base64')}` };
}

function errorName(error: unknown): string {
  if (error instanceof Error) return (error as NodeJS.ErrnoException).code ?? error.name;
  return 'unknown';
}
