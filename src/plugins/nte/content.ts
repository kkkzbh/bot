import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import type { NteAnnouncement, NteCalendarEvent, NteCode, NteTeam } from './contracts.js';
import { NteRefreshError, NteSnapshotError, NteSnapshotStore, type NteSnapshotInfo } from './content-cache.js';
import { NTE_CHARACTER_GROWTH } from './data/character-growth.js';

const BBS_API_ORIGIN = 'https://bbs-api.tajiduo.com';
const CODE_FEED_URL = 'https://newsimg.5054399.com/comm/mlcxqcommon/static/wap/js/data_173.js';
const ALLOWED_HOSTS = new Set(['bbs-api.tajiduo.com', 'newsimg.5054399.com']);
const NTE_COMMUNITY_ID = 2;
const OFFICIAL_COLUMN_ID = 4;
/** Tajiduo account that publishes the 异环 official column (nickname 异环, officialMaster). */
const OFFICIAL_AUTHOR_UIDS = new Set([10100006]);
const POST_PAGE_SIZE = 20;
const POST_PAGE_LIMIT = 4;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_JSON_BYTES = 4 * 1024 * 1024;
const MAX_FEED_BYTES = 512 * 1024;
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1_000;
const DAY_MS = 24 * 60 * 60 * 1_000;
/** A yearless date is accepted only when exactly one year places it inside this window around its reference. */
const YEARLESS_FORWARD_MS = 183 * DAY_MS;

const SNAPSHOT_KEYS = {
  posts: 'official-posts',
  feed: 'code-feed',
  teams: 'teams',
} as const;

export type NteContentOperation = 'announcements' | 'announcement' | 'codes' | 'teams' | 'calendar';
export type NteContentSource = 'official-posts' | 'post' | 'code-feed' | 'teams';
export type NteContentStage =
  | 'input'
  | 'request'
  | 'http'
  | 'body'
  | 'parse'
  | 'provider'
  | 'schema'
  | 'identity'
  | 'not-found'
  | 'cache-read'
  | 'cache-write';
export type NteContentKind = 'announcements' | 'codes' | 'teams';

const OPERATION_LABELS: Record<NteContentOperation, string> = {
  announcements: '官方公告',
  announcement: '公告详情',
  codes: '兑换码',
  teams: '官方配队',
  calendar: '活动日历',
};

const SOURCE_LABELS: Record<NteContentSource, string> = {
  'official-posts': '塔吉多官方资讯',
  post: '塔吉多帖子详情',
  'code-feed': '第三方兑换码聚合源',
  teams: '塔吉多官方配队',
};

interface UpstreamFailure {
  source: NteContentSource;
  stage: NteContentStage;
  status: number | null;
  providerCode: number | null;
  detail: string;
  diagnostic: string;
}

class NteUpstreamFailure extends Error {
  constructor(readonly failure: UpstreamFailure, cause?: unknown) {
    super(failure.diagnostic);
    this.name = 'NteUpstreamFailure';
    if (cause !== undefined) this.cause = cause;
  }
}

export class NteContentError extends Error {
  readonly operation: NteContentOperation;
  readonly source: NteContentSource | null;
  readonly stage: NteContentStage;
  readonly status: number | null;
  readonly providerCode: number | null;
  readonly diagnostic: string;
  /** Time of the last durable snapshot that was not served because it had expired. */
  readonly snapshotFetchedAt: number | null;

  constructor(
    message: string,
    options: {
      operation: NteContentOperation;
      source: NteContentSource | null;
      stage: NteContentStage;
      status?: number | null;
      providerCode?: number | null;
      diagnostic: string;
      snapshotFetchedAt?: number | null;
      cause?: unknown;
    },
  ) {
    super(message);
    this.name = 'NteContentError';
    this.operation = options.operation;
    this.source = options.source;
    this.stage = options.stage;
    this.status = options.status ?? null;
    this.providerCode = options.providerCode ?? null;
    this.diagnostic = options.diagnostic;
    this.snapshotFetchedAt = options.snapshotFetchedAt ?? null;
    if (options.cause !== undefined) this.cause = options.cause;
  }
}

export interface NteContentServiceOptions {
  cacheDir: string;
  cacheTtlMs: number;
  requestIntervalMs: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
  includeThirdPartyCodes?: boolean;
}

const envelopeSchema = z.object({
  code: z.number().int(),
  msg: z.string().nullish(),
  data: z.unknown().optional(),
});

const userSchema = z.object({
  uid: z.number().int(),
  nickname: z.string(),
  officialMaster: z.boolean().optional(),
});

const postSchema = z.object({
  postId: z.number().int().positive(),
  uid: z.number().int(),
  communityId: z.number().int(),
  columnId: z.number().int(),
  subject: z.string(),
  content: z.string().nullish(),
  structuredContent: z.string().nullish(),
  images: z.array(z.object({ url: z.string() })).nullish(),
  sendTime: z.number().int().positive(),
  isDelete: z.boolean().optional(),
});

const postListSchema = z.object({
  posts: z.array(z.unknown()),
  users: z.array(userSchema),
  version: z.number().int().nonnegative(),
  hasMore: z.boolean(),
});

const postFullSchema = z.object({
  post: z.unknown().nullish(),
  users: z.array(userSchema),
});

const segmentSchema = z.object({
  txt: z.string().optional(),
  image: z.string().optional(),
}).passthrough();

const teamEntrySchema = z.object({
  id: z.union([z.string(), z.number()]),
  name: z.string().min(1),
  desc: z.string().nullish(),
  icon: z.string().nullish(),
  imgs: z.array(z.string()).nullish(),
});

const feedEntrySchema = z.object({
  order: z.string(),
  reward: z.string().nullish(),
  label: z.string().nullish(),
  is_fail: z.enum(['0', '1']),
  update_time: z.string().regex(/^\d{9,11}$/),
});

const announcementSchema: z.ZodType<NteAnnouncement> = z.object({
  id: z.string(),
  title: z.string(),
  text: z.string(),
  images: z.array(z.string()),
  url: z.string().url(),
  publishedAt: z.number(),
});

const storedFeedEntrySchema = z.object({
  code: z.string(),
  rewards: z.string(),
  label: z.string(),
  failed: z.boolean(),
  updatedAt: z.number(),
});
type StoredFeedEntry = z.infer<typeof storedFeedEntrySchema>;

const teamSchema: z.ZodType<NteTeam> = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  icon: z.string(),
  images: z.array(z.string()),
});

const postsSnapshotSchema = z.array(announcementSchema);
const feedSnapshotSchema = z.array(storedFeedEntrySchema);
const teamsSnapshotSchema = z.array(teamSchema);

export class NteContentService {
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly store: NteSnapshotStore;
  private paceChain: Promise<void> = Promise.resolve();
  private lastRequestAt = Number.NEGATIVE_INFINITY;
  private disposed = false;

  constructor(private readonly options: NteContentServiceOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
    if (!Number.isFinite(options.requestIntervalMs) || options.requestIntervalMs < 0) {
      throw new Error(`invalid requestIntervalMs ${options.requestIntervalMs}`);
    }
    this.store = new NteSnapshotStore({ dir: options.cacheDir, ttlMs: options.cacheTtlMs, now: this.now });
  }

  /** Latest official column posts (bounded backfill), newest first. */
  async announcements(): Promise<NteAnnouncement[]> {
    const posts = await this.officialPosts('announcements');
    return posts.map((post) => ({ ...post, images: [...post.images] }));
  }

  async announcement(id: string): Promise<NteAnnouncement> {
    const postId = id.trim();
    if (!/^\d{1,12}$/.test(postId)) {
      throw new NteContentError('公告编号格式不正确，请使用公告列表中的数字编号。', {
        operation: 'announcement',
        source: null,
        stage: 'input',
        diagnostic: `invalid post id ${JSON.stringify(id.slice(0, 40))}`,
      });
    }
    const snapshot = await this.snapshot('announcement', `post-${postId}`, announcementSchema, async () => ({
      data: await this.fetchPostFull(postId),
      sources: [postUrl(postId)],
    }));
    return { ...snapshot.data, images: [...snapshot.data.images] };
  }

  /**
   * Official codes (announced / expired / unverified by explicit expiry evidence), plus codes
   * seen only in the third-party feed, which are never reported as announced.
   */
  async codes(): Promise<NteCode[]> {
    const posts = await this.officialPosts('codes');
    if (!this.options.includeThirdPartyCodes) return buildCodes(posts, [], this.now());
    const feed = await this.snapshot('codes', SNAPSHOT_KEYS.feed, feedSnapshotSchema, async () => ({
      data: await this.fetchCodeFeed(),
      sources: [CODE_FEED_URL],
    }));
    return buildCodes(posts, feed.data, this.now());
  }

  async teams(query?: string): Promise<NteTeam[]> {
    const snapshot = await this.snapshot('teams', SNAPSHOT_KEYS.teams, teamsSnapshotSchema, async () => ({
      data: await this.fetchTeams(),
      sources: [`${BBS_API_ORIGIN}/apihub/awapi/yh/team`],
    }));
    const teams = snapshot.data.map((team) => ({ ...team, images: [...team.images] }));
    return query === undefined || !query.trim() ? teams : matchTeams(teams, query);
  }

  /** Current and upcoming events taken from labelled date ranges in official posts. */
  async calendar(): Promise<NteCalendarEvent[]> {
    const posts = await this.officialPosts('calendar');
    return buildCalendar(posts, this.now());
  }

  /** Fetch time and source URLs of the stored snapshot behind a content kind, without refreshing. */
  async snapshotInfo(kind: NteContentKind): Promise<NteSnapshotInfo | null> {
    if (kind === 'announcements' || (kind === 'codes' && !this.options.includeThirdPartyCodes)) return this.store.info(SNAPSHOT_KEYS.posts, postsSnapshotSchema);
    if (kind === 'teams') return this.store.info(SNAPSHOT_KEYS.teams, teamsSnapshotSchema);
    const [posts, feed] = await Promise.all([
      this.store.info(SNAPSHOT_KEYS.posts, postsSnapshotSchema),
      this.store.info(SNAPSHOT_KEYS.feed, feedSnapshotSchema),
    ]);
    if (!posts || !feed) return null;
    return { key: 'codes', sources: [...posts.sources, ...feed.sources], fetchedAt: Math.min(posts.fetchedAt, feed.fetchedAt) };
  }

  /** Forces the next read of the given content kinds (default: all) to refetch from upstream. */
  async invalidate(kinds: NteContentKind[] = ['announcements', 'codes', 'teams']): Promise<void> {
    const keys = new Set<string>();
    for (const kind of kinds) {
      if (kind === 'announcements' || kind === 'codes') keys.add(SNAPSHOT_KEYS.posts);
      if (kind === 'codes') keys.add(SNAPSHOT_KEYS.feed);
      if (kind === 'teams') keys.add(SNAPSHOT_KEYS.teams);
    }
    await this.store.invalidate([...keys]);
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await this.store.drain();
  }

  private async officialPosts(operation: NteContentOperation): Promise<NteAnnouncement[]> {
    const snapshot = await this.snapshot(operation, SNAPSHOT_KEYS.posts, postsSnapshotSchema, async () => ({
      data: await this.fetchOfficialPosts(),
      sources: [officialListUrl(0)],
    }));
    return snapshot.data;
  }

  private async snapshot<T>(
    operation: NteContentOperation,
    key: string,
    schema: z.ZodType<T>,
    refresh: () => Promise<{ data: T; sources: string[] }>,
  ) {
    if (this.disposed) {
      throw new NteContentError(`异环${OPERATION_LABELS[operation]}服务已停止。`, {
        operation,
        source: null,
        stage: 'request',
        diagnostic: 'content service disposed',
      });
    }
    try {
      return await this.store.get(key, schema, refresh);
    } catch (error) {
      throw toContentError(operation, error);
    }
  }

  private async fetchOfficialPosts(): Promise<NteAnnouncement[]> {
    const posts = new Map<string, NteAnnouncement>();
    let cursor = 0;
    let seen = 0;
    for (let page = 0; page < POST_PAGE_LIMIT; page += 1) {
      const data = parseWith('official-posts', postListSchema, await this.requestJson('official-posts', officialListUrl(cursor), MAX_JSON_BYTES), 'post list');
      const users = new Map(data.users.map((user) => [user.uid, user]));
      for (const raw of data.posts) {
        const post = parseWith('official-posts', postSchema, raw, 'post');
        seen += 1;
        if (post.isDelete || post.communityId !== NTE_COMMUNITY_ID || post.columnId !== OFFICIAL_COLUMN_ID) continue;
        if (!isOfficialAuthor(post.uid, users)) continue;
        const announcement = normalizePost('official-posts', post);
        if (!posts.has(announcement.id)) posts.set(announcement.id, announcement);
      }
      if (!data.hasMore || data.posts.length === 0) break;
      if (cursor !== 0 && data.version >= cursor) break;
      cursor = data.version;
    }
    if (seen > 0 && posts.size === 0) {
      throw new NteUpstreamFailure({
        source: 'official-posts',
        stage: 'identity',
        status: 200,
        providerCode: 0,
        detail: '没有来自异环官方账号的帖子',
        diagnostic: `official column returned ${seen} posts but none from official authors ${[...OFFICIAL_AUTHOR_UIDS].join(',')}`,
      });
    }
    return [...posts.values()].sort((left, right) => right.publishedAt - left.publishedAt);
  }

  private async fetchPostFull(postId: string): Promise<NteAnnouncement> {
    const url = `${BBS_API_ORIGIN}/bbs/wapi/getPostFull?postId=${postId}`;
    const data = parseWith('post', postFullSchema, await this.requestJson('post', url, MAX_JSON_BYTES), 'post detail');
    if (data.post == null) {
      throw new NteUpstreamFailure({
        source: 'post',
        stage: 'not-found',
        status: 200,
        providerCode: 0,
        detail: '帖子不存在',
        diagnostic: `post ${postId} missing from getPostFull`,
      });
    }
    const post = parseWith('post', postSchema, data.post, 'post');
    if (post.isDelete || String(post.postId) !== postId) {
      throw new NteUpstreamFailure({
        source: 'post',
        stage: 'not-found',
        status: 200,
        providerCode: 0,
        detail: '帖子不存在或已删除',
        diagnostic: `post ${postId} deleted=${String(post.isDelete)} returnedId=${post.postId}`,
      });
    }
    const users = new Map(data.users.map((user) => [user.uid, user]));
    if (post.communityId !== NTE_COMMUNITY_ID || post.columnId !== OFFICIAL_COLUMN_ID || !isOfficialAuthor(post.uid, users)) {
      throw new NteUpstreamFailure({
        source: 'post',
        stage: 'identity',
        status: 200,
        providerCode: 0,
        detail: '该帖子不是异环官方资讯',
        diagnostic: `post ${postId} community=${post.communityId} column=${post.columnId} uid=${post.uid}`,
      });
    }
    return normalizePost('post', post);
  }

  private async fetchTeams(): Promise<NteTeam[]> {
    const data = parseWith('teams', z.array(teamEntrySchema), await this.requestJson('teams', `${BBS_API_ORIGIN}/apihub/awapi/yh/team`, MAX_JSON_BYTES), 'team list');
    return data.map((entry) => ({
      id: String(entry.id),
      name: entry.name.trim(),
      description: (entry.desc ?? '').trim(),
      icon: httpsUrl(entry.icon) ?? '',
      images: (entry.imgs ?? []).flatMap((image) => httpsUrl(image) ?? []),
    }));
  }

  private async fetchCodeFeed(): Promise<StoredFeedEntry[]> {
    const text = await this.requestText('code-feed', CODE_FEED_URL, MAX_FEED_BYTES);
    // The feed is a JavaScript assignment; it is parsed as JSON data and never evaluated.
    const match = /^\s*var\s+mlList\s*=\s*(\[[\s\S]*\])\s*;?\s*$/.exec(text);
    if (!match) {
      throw upstreamFailure('code-feed', 'parse', 200, null, `feed is not a mlList assignment: ${clip(text)}`);
    }
    let payload: unknown;
    try {
      payload = JSON.parse(match[1]);
    } catch (error) {
      throw upstreamFailure('code-feed', 'parse', 200, null, `feed array is not JSON: ${describeError(error)}`, error);
    }
    const entries = parseWith('code-feed', z.array(feedEntrySchema), payload, 'feed entries');
    return entries.flatMap((entry) => {
      const code = entry.order.trim();
      if (!isCodeToken(code)) return [];
      return [{
        code,
        rewards: (entry.reward ?? '').trim(),
        label: (entry.label ?? '').trim(),
        failed: entry.is_fail === '1',
        updatedAt: Number(entry.update_time) * 1_000,
      }];
    });
  }

  private async requestJson(source: NteContentSource, url: string, maxBytes: number): Promise<unknown> {
    const { status, text } = await this.request(source, url, maxBytes, 'application/json');
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch (error) {
      throw upstreamFailure(source, 'parse', status, null, `response is not JSON: ${clip(text)}`, error);
    }
    const envelope = envelopeSchema.safeParse(payload);
    if (!envelope.success) {
      throw upstreamFailure(source, 'schema', status, null, `envelope mismatch: ${describeIssue(envelope.error)}`);
    }
    if (envelope.data.code !== 0) {
      const message = clip(envelope.data.msg ?? '');
      throw new NteUpstreamFailure({
        source,
        stage: 'provider',
        status,
        providerCode: envelope.data.code,
        detail: `返回错误码 ${envelope.data.code}${message ? `（${message}）` : ''}`,
        diagnostic: `${source} code=${envelope.data.code} msg=${message}`,
      });
    }
    return envelope.data.data;
  }

  private async requestText(source: NteContentSource, url: string, maxBytes: number): Promise<string> {
    return (await this.request(source, url, maxBytes, '*/*')).text;
  }

  private async request(source: NteContentSource, url: string, maxBytes: number, accept: string): Promise<{ status: number; text: string }> {
    const target = new URL(url);
    if (target.protocol !== 'https:' || !ALLOWED_HOSTS.has(target.hostname)) {
      throw upstreamFailure(source, 'request', null, null, `refused non-allowlisted URL host=${target.hostname}`);
    }
    await this.pace();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error(`timeout after ${REQUEST_TIMEOUT_MS}ms`)), REQUEST_TIMEOUT_MS);
    try {
      let response: Response;
      try {
        response = await this.fetchImpl(target.href, {
          method: 'GET',
          headers: { accept, 'user-agent': 'Mozilla/5.0' },
          redirect: 'error',
          credentials: 'omit',
          signal: controller.signal,
        });
      } catch (error) {
        throw new NteUpstreamFailure({
          source,
          stage: 'request',
          status: null,
          providerCode: null,
          detail: controller.signal.aborted ? '请求超时' : '网络请求失败',
          diagnostic: `${source} request failed: ${describeError(error)}`,
        }, error);
      }
      let text: string;
      try {
        text = await readBoundedText(response, maxBytes);
      } catch (error) {
        throw upstreamFailure(source, 'body', response.status, null, `body read failed: ${describeError(error)}`, error);
      }
      if (!response.ok) {
        throw new NteUpstreamFailure({
          source,
          stage: 'http',
          status: response.status,
          providerCode: null,
          detail: `返回 HTTP ${response.status}`,
          diagnostic: `${source} HTTP ${response.status} body=${clip(text)}`,
        });
      }
      return { status: response.status, text };
    } finally {
      clearTimeout(timer);
    }
  }

  private async pace(): Promise<void> {
    const previous = this.paceChain;
    let release!: () => void;
    this.paceChain = new Promise((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      const wait = this.lastRequestAt + this.options.requestIntervalMs - performance.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      this.lastRequestAt = performance.now();
    } finally {
      release();
    }
  }
}

function officialListUrl(cursor: number): string {
  return `${BBS_API_ORIGIN}/bbs/wapi/getOfficialPostList?columnId=${OFFICIAL_COLUMN_ID}&count=${POST_PAGE_SIZE}&version=${cursor}&officialType=0`;
}

function postUrl(postId: string): string {
  return `https://www.tajiduo.com/bbs/index.html#/post?postId=${postId}&id=${NTE_COMMUNITY_ID}`;
}

function isOfficialAuthor(uid: number, users: Map<number, z.infer<typeof userSchema>>): boolean {
  return OFFICIAL_AUTHOR_UIDS.has(uid) && users.get(uid)?.officialMaster === true;
}

function normalizePost(source: NteContentSource, post: z.infer<typeof postSchema>): NteAnnouncement {
  const images: string[] = [];
  const addImage = (value: string | undefined) => {
    const url = httpsUrl(value);
    if (url && !images.includes(url)) images.push(url);
  };
  let text: string;
  if (post.structuredContent) {
    let segments: unknown;
    try {
      segments = JSON.parse(post.structuredContent);
    } catch (error) {
      throw upstreamFailure(source, 'schema', 200, 0, `post ${post.postId} structuredContent is not JSON`, error);
    }
    const parsed = z.array(segmentSchema).safeParse(segments);
    if (!parsed.success) {
      throw upstreamFailure(source, 'schema', 200, 0, `post ${post.postId} structuredContent mismatch: ${describeIssue(parsed.error)}`);
    }
    text = parsed.data.map((segment) => segment.txt ?? '').join('');
    for (const segment of parsed.data) addImage(segment.image);
  } else {
    text = htmlToText(post.content ?? '');
  }
  for (const image of post.images ?? []) addImage(image.url);
  return {
    id: String(post.postId),
    title: post.subject.trim(),
    text: normalizeText(text),
    images,
    url: postUrl(String(post.postId)),
    publishedAt: post.sendTime,
  };
}

function htmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

function normalizeText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function httpsUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Dates (official CN times are UTC+8)

interface DateParts {
  year: number | null;
  month: number;
  day: number;
  hour: number | null;
  minute: number | null;
  second: number | null;
}

interface DateMatch {
  parts: DateParts;
  index: number;
  end: number;
}

export interface ResolvedInstant {
  at: number;
  /** false when only the calendar day is known. */
  precise: boolean;
}

const DATE_PATTERN = /(?:(\d{4})\s*[年/.-]\s*)?(\d{1,2})\s*[月/.-]\s*(\d{1,2})\s*[日号]?(?:\s*(\d{1,2})\s*(?:[:：]|点|时)\s*(?:(\d{1,2})\s*分?)?(?:\s*[:：]\s*(\d{1,2})\s*秒?)?)?/g;
const RANGE_SEPARATOR = /^\s*(?:版本更新后|更新后|起|开始)?\s*(?:[-–—~～]|至|到)\s*$/;

function findDates(text: string): DateMatch[] {
  const matches: DateMatch[] = [];
  for (const match of text.matchAll(DATE_PATTERN)) {
    const parts: DateParts = {
      year: match[1] ? Number(match[1]) : null,
      month: Number(match[2]),
      day: Number(match[3]),
      hour: match[4] === undefined ? null : Number(match[4]),
      minute: match[5] === undefined ? null : Number(match[5]),
      second: match[6] === undefined ? null : Number(match[6]),
    };
    matches.push({ parts, index: match.index, end: match.index + match[0].length });
  }
  return matches;
}

function shanghaiYear(epochMs: number): number {
  return new Date(epochMs + SHANGHAI_OFFSET_MS).getUTCFullYear();
}

/** Epoch ms for the given wall-clock parts in UTC+8, or null when the parts are not a real date/time. */
function partsToEpoch(parts: DateParts, year: number, mode: 'start' | 'end'): ResolvedInstant | null {
  const { month, day, hour, minute, second } = parts;
  if (month < 1 || month > 12 || day < 1) return null;
  const dayStart = Date.UTC(year, month - 1, day);
  if (new Date(dayStart).getUTCDate() !== day) return null;
  if (hour === null) {
    const at = mode === 'start' ? dayStart : dayStart + DAY_MS - 1_000;
    return { at: at - SHANGHAI_OFFSET_MS, precise: false };
  }
  const minuteValue = minute ?? 0;
  const secondValue = second ?? 0;
  if (hour > 24 || minuteValue > 59 || secondValue > 59) return null;
  if (hour === 24 && (minuteValue !== 0 || secondValue !== 0)) return null;
  const at = dayStart + ((hour * 60 + minuteValue) * 60 + secondValue) * 1_000;
  return { at: at - SHANGHAI_OFFSET_MS, precise: true };
}

/**
 * Resolves a date against a reference instant. Explicit years are taken as written. A yearless
 * date must fall in [reference - lookBehind, reference + 183 days] for exactly one candidate year;
 * otherwise it is ambiguous and null is returned.
 */
export function resolveDate(parts: DateParts, reference: number, mode: 'start' | 'end', lookBehindMs: number): ResolvedInstant | null {
  if (parts.year !== null) return partsToEpoch(parts, parts.year, mode);
  const year = shanghaiYear(reference);
  const candidates = [year - 1, year, year + 1]
    .map((candidateYear) => partsToEpoch(parts, candidateYear, mode))
    .filter((candidate): candidate is ResolvedInstant => candidate !== null)
    .filter((candidate) => candidate.at >= reference - lookBehindMs && candidate.at <= reference + YEARLESS_FORWARD_MS);
  return candidates.length === 1 ? candidates[0] : null;
}

function mentionsForeignTimezone(text: string): boolean {
  const match = /(?:UTC|GMT)\s*([+-])\s*(\d{1,2})/i.exec(text);
  if (!match) return /(?:UTC|GMT)(?![+\-\s]*\d)/i.test(text);
  return !(match[1] === '+' && Number(match[2]) === 8);
}

interface ParsedRange {
  start: ResolvedInstant | null;
  end: ResolvedInstant | null;
}

/** Parses "A - B", "A起", or a single end date from a labelled value. */
function parseRange(value: string, reference: number): ParsedRange | null {
  if (mentionsForeignTimezone(value)) return null;
  const dates = findDates(value);
  if (dates.length === 0) return null;
  if (dates.length >= 2 && RANGE_SEPARATOR.test(value.slice(dates[0].end, dates[1].index))) {
    const start = resolveDate(dates[0].parts, reference, 'start', 120 * DAY_MS);
    if (!start) return null;
    const end = resolveDate(dates[1].parts, start.at, 'end', 0);
    if (!end || end.at < start.at) return null;
    return { start, end };
  }
  if (dates.length !== 1) return null;
  const tail = value.slice(dates[0].end);
  if (/^\s*(?:起|开始|开启|上线)/.test(tail)) {
    const start = resolveDate(dates[0].parts, reference, 'start', 120 * DAY_MS);
    return start ? { start, end: null } : null;
  }
  const end = resolveDate(dates[0].parts, reference, 'end', DAY_MS);
  return end ? { start: null, end } : null;
}

// ---------------------------------------------------------------------------
// Codes

const CODE_TOKEN = /^[A-Za-z0-9]{6,32}$/;

function isCodeToken(value: string): boolean {
  return CODE_TOKEN.test(value) && /[A-Z]/.test(value);
}

type CodeField = 'code' | 'reward' | 'expiry';

const CODE_LABELS: Array<{ field: CodeField; pattern: RegExp }> = [
  { field: 'code', pattern: /^(?:兑换码|礼包码|激活码)(?:名称|内容)?\s*(?:[:：]\s*|$)/ },
  { field: 'reward', pattern: /^(?:兑换)?奖励(?:内容)?\s*(?:[:：]\s*|$)/ },
  { field: 'expiry', pattern: /^(?:截止时间|截止日期|兑换截止时间|有效期至|有效期|有效时间|兑换时间|兑换期限|过期时间)\s*(?:[:：]\s*|$)/ },
];

interface CodeBlock {
  code: string;
  rewards: string[];
  expiries: string[];
}

export interface ExtractedOfficialCode {
  code: string;
  rewards: string;
  /** Raw expiry statement mapped to this code, or null when absent or ambiguous. */
  expiry: string | null;
}

function stripDecoration(line: string): string {
  return line.replace(/^[\s▼▲▸▶►•·●◆■★☆🔹【[]+/u, '').replace(/[\s】\]]+$/u, '').trim();
}

/** Extracts codes from an official post. Fields are mapped only when the article structure makes the mapping unambiguous. */
export function extractOfficialCodes(text: string): ExtractedOfficialCode[] {
  if (!/兑换码|礼包码|激活码/.test(text)) return [];
  const header = { rewards: [] as string[], expiries: [] as string[] };
  const blocks: CodeBlock[] = [];
  let section: CodeField | null = null;

  const accept = (field: CodeField, value: string): boolean => {
    const trimmed = value.trim();
    if (!trimmed) return false;
    if (field === 'code') {
      const tokens = trimmed.split(/[\s、,，/|]+/).filter(Boolean);
      if (tokens.length === 0 || !tokens.every(isCodeToken)) return false;
      for (const token of tokens) blocks.push({ code: token, rewards: [], expiries: [] });
      return true;
    }
    const target = blocks.at(-1) ?? header;
    (field === 'reward' ? target.rewards : target.expiries).push(trimmed);
    return true;
  };

  for (const rawLine of text.split('\n')) {
    const line = stripDecoration(rawLine);
    if (!line) continue;
    const label = CODE_LABELS.find((entry) => entry.pattern.test(line));
    if (label) {
      const value = line.replace(label.pattern, '');
      section = label.field;
      if (value && accept(label.field, value) && label.field !== 'code') section = null;
      continue;
    }
    if (section === null) continue;
    if (!accept(section, line) || section !== 'code') section = null;
  }

  if (blocks.length === 0) return [];
  const unique = (values: string[]) => [...new Set(values)];
  if (blocks.length === 1) {
    const [block] = blocks;
    const expiries = unique([...header.expiries, ...block.expiries]);
    return [{
      code: block.code,
      rewards: unique([...header.rewards, ...block.rewards]).join('；'),
      expiry: expiries.length === 1 ? expiries[0] : null,
    }];
  }

  const mapField = (pick: (block: CodeBlock) => string[], headerValues: string[]): Array<string | null> => {
    if (blocks.every((block) => unique(pick(block)).length === 1)) return blocks.map((block) => pick(block)[0]);
    const shared = unique(headerValues);
    if (blocks.every((block) => pick(block).length === 0) && shared.length === 1) return blocks.map(() => shared[0]);
    return blocks.map(() => null);
  };
  const rewards = mapField((block) => block.rewards, header.rewards);
  const expiries = mapField((block) => block.expiries, header.expiries);
  return blocks.map((block, index) => ({ code: block.code, rewards: rewards[index] ?? '', expiry: expiries[index] }));
}

interface ExpiryEvidence {
  expiresAt: number | null;
  /** Known expired even if the exact instant is not known (date-only deadline already passed). */
  expired: boolean;
}

function evaluateExpiry(statement: string | null, reference: number, now: number): ExpiryEvidence {
  if (!statement || /长期|永久/.test(statement)) return { expiresAt: null, expired: false };
  const range = parseRange(statement, reference);
  const end = range?.end ?? null;
  if (!end) return { expiresAt: null, expired: false };
  if (end.precise) return { expiresAt: end.at, expired: end.at <= now };
  // Date-only deadline: never claim validity, but a deadline whose whole day has passed is known expired.
  return { expiresAt: null, expired: end.at < now };
}

export function buildCodes(posts: NteAnnouncement[], feed: StoredFeedEntry[], now: number): NteCode[] {
  const official = new Map<string, NteCode>();
  for (const post of [...posts].sort((left, right) => right.publishedAt - left.publishedAt)) {
    for (const extracted of extractOfficialCodes(post.text)) {
      const evidence = evaluateExpiry(extracted.expiry, post.publishedAt, now);
      const status: NteCode['status'] = evidence.expired ? 'expired' : evidence.expiresAt !== null ? 'announced' : 'unverified';
      const candidate: NteCode = {
        code: extracted.code,
        rewards: extracted.rewards,
        region: 'cn',
        expiresAt: evidence.expiresAt,
        status,
        sourceUrl: post.url,
        publishedAt: post.publishedAt,
      };
      const key = `cn:${candidate.code}`;
      const existing = official.get(key);
      // Newest post wins, except that a dated record is not replaced by an undated one.
      if (!existing || (existing.expiresAt === null && candidate.expiresAt !== null && existing.status !== 'expired')) {
        official.set(key, candidate);
      }
    }
  }

  const merged = new Map(official);
  for (const entry of feed) {
    const key = `cn:${entry.code}`;
    if (merged.has(key)) continue;
    const evidence = evaluateExpiry(entry.label || null, entry.updatedAt, now);
    merged.set(key, {
      code: entry.code,
      rewards: entry.rewards,
      region: 'cn',
      expiresAt: evidence.expiresAt,
      // Third-party records are never "announced"; their stale is_fail=0 flag cannot revive a passed deadline.
      status: entry.failed || evidence.expired ? 'expired' : 'unverified',
      sourceUrl: CODE_FEED_URL,
      publishedAt: entry.updatedAt,
    });
  }

  const rank: Record<NteCode['status'], number> = { announced: 0, unverified: 1, expired: 2 };
  return [...merged.values()].sort((left, right) =>
    rank[left.status] - rank[right.status]
    || (left.status === 'announced' ? (left.expiresAt ?? 0) - (right.expiresAt ?? 0) : 0)
    || right.publishedAt - left.publishedAt
    || left.code.localeCompare(right.code));
}

// ---------------------------------------------------------------------------
// Calendar

const TIME_LABEL = /^(活动时间|联动时间|开放时间|兑换时间|领取时间|报名时间)\s*(?:[:：]\s*(.*))?$/;
const SECTION_HEADING = /^(?:🔹|【|〖)\s*(.{2,24}?)\s*(?:🔹|】|〗)$/u;
const LABEL_SUFFIX: Record<string, string> = { 兑换时间: '兑换期', 领取时间: '领取期', 报名时间: '报名期' };
const VERSION_START = /(\d+\.\d+)\s*版本\s*「([^」]{1,30})」\s*(?:将于|于)\s*((?:\d{4}\s*年\s*)?\d{1,2}\s*月\s*\d{1,2}\s*日(?:\s*\d{1,2}[:：]\d{2})?)\s*(?:与|正式|上线|开启|更新|见面)/;

interface DatedEvent extends NteCalendarEvent {
  kind: 'version' | 'activity';
}

export function extractCalendarEvents(post: NteAnnouncement): DatedEvent[] {
  const events: DatedEvent[] = [];
  const lines = post.text.split('\n').map((line) => line.trim());
  let section: string | null = null;
  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index];
    if (!rawLine) continue;
    const heading = SECTION_HEADING.exec(rawLine);
    if (heading) {
      section = heading[1].trim();
      continue;
    }
    const line = stripDecoration(rawLine);
    const label = TIME_LABEL.exec(line);
    if (!label) continue;
    let value = label[2]?.trim() ?? '';
    if (!value) value = lines.slice(index + 1).find((next) => next.length > 0) ?? '';
    const range = parseRange(value, post.publishedAt);
    if (!range || (!range.start && !range.end)) continue;
    const suffix = LABEL_SUFFIX[label[1]];
    const title = [post.title, section, suffix].filter(Boolean).join(' · ');
    const event: DatedEvent = {
      kind: 'activity',
      id: `${post.id}-${events.length + 1}`,
      title,
      startsAt: range.start?.at ?? null,
      endsAt: range.end?.at ?? null,
      sourceUrl: post.url,
    };
    if (!events.some((existing) => existing.title === event.title && existing.startsAt === event.startsAt && existing.endsAt === event.endsAt)) {
      events.push(event);
    }
  }

  const version = VERSION_START.exec(post.text);
  if (version) {
    const [date] = findDates(version[3]);
    const start = date ? resolveDate(date.parts, post.publishedAt, 'start', DAY_MS) : null;
    if (start) {
      events.push({
        kind: 'version',
        id: `version-${version[1]}`,
        title: `${version[1]}版本「${version[2]}」`,
        startsAt: start.at,
        endsAt: null,
        sourceUrl: post.url,
      });
    }
  }
  return events;
}

export function buildCalendar(posts: NteAnnouncement[], now: number): NteCalendarEvent[] {
  const activities: DatedEvent[] = [];
  const versions = new Map<string, DatedEvent>();
  for (const post of [...posts].sort((left, right) => right.publishedAt - left.publishedAt)) {
    for (const event of extractCalendarEvents(post)) {
      if (event.kind === 'version') {
        if (!versions.has(event.id)) versions.set(event.id, event);
      } else {
        activities.push(event);
      }
    }
  }

  const orderedVersions = [...versions.values()].sort((left, right) => (left.startsAt ?? 0) - (right.startsAt ?? 0));
  for (let index = 0; index < orderedVersions.length - 1; index += 1) {
    orderedVersions[index].endsAt = orderedVersions[index + 1].startsAt;
  }
  const started = orderedVersions.filter((version) => version.startsAt !== null && version.startsAt <= now);
  const visibleVersions = [
    ...started.slice(-1),
    ...orderedVersions.filter((version) => version.startsAt !== null && version.startsAt > now),
  ];
  const visibleActivities = activities.filter((event) =>
    event.endsAt !== null ? event.endsAt > now : event.startsAt !== null && event.startsAt > now);

  return [...visibleVersions, ...visibleActivities]
    .sort((left, right) =>
      (left.startsAt ?? Number.NEGATIVE_INFINITY) - (right.startsAt ?? Number.NEGATIVE_INFINITY)
      || (left.endsAt ?? Number.POSITIVE_INFINITY) - (right.endsAt ?? Number.POSITIVE_INFINITY)
      || left.title.localeCompare(right.title))
    .map(({ kind: _kind, ...event }) => event);
}

// ---------------------------------------------------------------------------
// Teams

function normalizeName(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[\s·・•「」『』()（）]/g, '');
}

export function matchTeams(teams: NteTeam[], query: string): NteTeam[] {
  const wanted = normalizeName(query);
  if (!wanted) return teams;
  const aliasIds = new Set<string>();
  for (const character of NTE_CHARACTER_GROWTH.characters) {
    const names: readonly string[] = [character.name, ...character.aliases];
    if (character.id === query.trim() || names.some((name) => normalizeName(name) === wanted)) aliasIds.add(character.id);
  }
  const exact = teams.filter((team) => team.id === query.trim() || normalizeName(team.name) === wanted || aliasIds.has(team.id));
  if (exact.length > 0) return exact;
  return teams.filter((team) => normalizeName(team.name).includes(wanted));
}

// ---------------------------------------------------------------------------
// Errors and helpers

function parseWith<T>(source: NteContentSource, schema: z.ZodType<T>, value: unknown, what: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw upstreamFailure(source, 'schema', 200, 0, `${what} mismatch: ${describeIssue(parsed.error)}`);
  return parsed.data;
}

function upstreamFailure(
  source: NteContentSource,
  stage: NteContentStage,
  status: number | null,
  providerCode: number | null,
  diagnostic: string,
  cause?: unknown,
): NteUpstreamFailure {
  const detail: Partial<Record<NteContentStage, string>> = {
    request: '请求被拒绝',
    body: '响应读取失败',
    parse: '响应格式无法解析',
    schema: '数据结构与预期不符',
  };
  return new NteUpstreamFailure({
    source,
    stage,
    status,
    providerCode,
    detail: detail[stage] ?? '请求失败',
    diagnostic: `${source} ${stage}: ${diagnostic}`,
  }, cause);
}

function toContentError(operation: NteContentOperation, error: unknown): NteContentError {
  const snapshotFetchedAt = error instanceof NteRefreshError ? error.snapshotFetchedAt : null;
  const inner = error instanceof NteRefreshError ? error.cause : error;
  if (inner instanceof NteUpstreamFailure) {
    const failure = inner.failure;
    return new NteContentError(`获取异环${OPERATION_LABELS[operation]}失败：${SOURCE_LABELS[failure.source]}${failure.detail}。`, {
      operation,
      source: failure.source,
      stage: failure.stage,
      status: failure.status,
      providerCode: failure.providerCode,
      diagnostic: failure.diagnostic,
      snapshotFetchedAt,
      cause: inner,
    });
  }
  if (inner instanceof NteSnapshotError) {
    return new NteContentError(inner.message, {
      operation,
      source: null,
      stage: inner.stage,
      diagnostic: inner.diagnostic,
      snapshotFetchedAt,
      cause: inner,
    });
  }
  return new NteContentError(`获取异环${OPERATION_LABELS[operation]}失败：内部错误。`, {
    operation,
    source: null,
    stage: 'request',
    diagnostic: describeError(inner),
    snapshotFetchedAt,
    cause: inner,
  });
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error(`content-length ${declared} exceeds ${maxBytes}`);
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error(`body exceeds ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  return new TextDecoder('utf-8').decode(Buffer.concat(chunks));
}

function clip(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
}

function describeIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  return issue ? `${issue.path.join('.') || '(root)'}: ${issue.message}` : 'unknown issue';
}

function describeError(error: unknown): string {
  if (error instanceof Error) return clip(`${error.name}: ${error.message}`);
  return clip(String(error));
}
