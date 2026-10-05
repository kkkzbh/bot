import { randomUUID } from 'node:crypto';
import type { Context, Logger } from 'koishi';
import { ModelConfigError, serializeModelConfigDiagnostic, type ModelRuntimeClient } from '../../model-config/index.js';
import { redactAdminLogContent } from '../../shared/log-redaction.js';
import { MemoryError, type MemoryConfig, type MemoryFact, type MemoryMessage, type MemorySegment, type MemoryProfile, type MemorySensitivity } from '../../types/memory.js';
import { fromVectorBuffer, similarity, toVectorBuffer, type EmbeddingClient } from './embedding-client.js';
import { buildExtractionRequest, parseExtraction, validateExtraction, type ExtractionInput, type ValidatedExtraction } from './extraction.js';
import { assertProfileRevisions, ensureProfile, invalidateProfile, MemorySnapshotChanged } from './state.js';
import { TABLES } from './schema.js';
import { nextNightlyAt } from './segmenter.js';

const POLL_INTERVAL_MS = 60_000;
const RETRY_DELAYS_MS = [5 * 60_000, 30 * 60_000];
const CONTEXT_MESSAGES = 8;
const MAX_PARTICIPANTS = 20;
const CANDIDATES_PER_USER = 10;
const MIN_MEANINGFUL_MESSAGES = 5;
const MAX_OUTPUT_TOKENS = 4096;

type ClaimedSegment = MemorySegment & { runToken: string };

type ModelRuntime = Pick<ModelRuntimeClient, 'resolve' | 'executeChat'>;

/** Characters left after removing whitespace, punctuation and emoji. */
function meaningfulLength(text: string): number {
  return text.replace(/[\s\p{P}\p{S}\p{Extended_Pictographic}]/gu, '').length;
}

function startOfLocalDay(now: number): number {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

export function memoryDiagnostic(error: unknown, stage: string): Record<string, unknown> {
  const detail = error instanceof ModelConfigError ? error.toJSON()
    : error instanceof MemoryError ? error.detail
    : serializeModelConfigDiagnostic(error);
  const diagnostic = {
    operation: 'extract', stage: error instanceof MemoryError ? error.stage : stage,
    message: error instanceof Error ? error.message : String(error), detail,
  };
  return JSON.parse(JSON.stringify(diagnostic, (_key, value) => typeof value === 'string' ? redactAdminLogContent(value) : value));
}

/** Processes queued segments one at a time into L2 episodes and L3 facts. */
export class MemoryExtractionWorker {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private rerun = false;
  private activeRun: Promise<boolean> | null = null;
  private disabledLogged = false;
  private readonly shutdown = new AbortController();

  constructor(
    private readonly database: Context['database'],
    private readonly config: MemoryConfig,
    private readonly modelRuntime: ModelRuntime,
    private readonly embeddings: EmbeddingClient,
    private readonly logger: Pick<Logger, 'info' | 'warn'>,
    private readonly now: () => number = Date.now,
  ) {}

  async start(): Promise<void> {
    // A segment left processing by a stopped runtime is retried from the start.
    await this.database.set(TABLES.segment, { status: 'processing' }, { status: 'queued', runAfter: this.now(), runToken: null });
    this.wake();
  }

  async stop(): Promise<void> {
    this.shutdown.abort(new Error('memory worker stopped'));
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.activeRun;
    await this.running;
  }

  wake(): void {
    if (this.shutdown.signal.aborted) return;
    if (this.running) { this.rerun = true; return; }
    this.running = this.drain().finally(() => {
      this.running = null;
      if (this.rerun) { this.rerun = false; this.wake(); return; }
      this.schedule();
    });
  }

  /** Resolves when the current drain, if any, finishes; for tests and shutdown. */
  idle(): Promise<void> {
    return this.running ?? Promise.resolve();
  }

  private schedule(): void {
    if (this.shutdown.signal.aborted) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; this.wake(); }, POLL_INTERVAL_MS);
    this.timer.unref?.();
  }

  private async drain(): Promise<void> {
    try {
      while (!this.shutdown.signal.aborted && await this.runOnce());
    } catch (error) {
      this.logger.warn('memory worker failed: %s', error instanceof Error ? error.message : String(error));
    }
  }

  /** Handles the next due segment; returns false when nothing is due. */
  runOnce(): Promise<boolean> {
    if (this.shutdown.signal.aborted) return Promise.resolve(false);
    if (!this.activeRun) this.activeRun = this.extractNext().finally(() => { this.activeRun = null; });
    return this.activeRun;
  }

  private async extractNext(): Promise<boolean> {
    const now = this.now();
    let [segment] = await this.database.get(TABLES.segment, { status: 'queued', runAfter: { $lte: now } }, { sort: { runAfter: 'asc', id: 'asc' }, limit: 1 });
    if (!segment) return false;
    const binding = this.modelRuntime.resolve('memory.extract');
    if (binding.mode === 'disabled') {
      if (!this.disabledLogged) this.logger.info('memory extraction is disabled; %s stays queued', `segment ${segment.id}`);
      this.disabledLogged = true;
      return false;
    }
    this.disabledLogged = false;
    const processedToday = await this.database.get(TABLES.segment, { status: 'done', processedAt: { $gte: startOfLocalDay(now) } }, ['id']);
    if (processedToday.length >= this.config.globalDailyLimit) {
      await this.database.set(TABLES.segment, { id: segment.id }, { runAfter: nextNightlyAt(now, this.config.nightlyHour) });
      this.logger.info('memory extraction reached the daily limit of %d; segment %d deferred', this.config.globalDailyLimit, segment.id);
      return true;
    }
    const attempts = segment.attempts + 1;
    const runToken = randomUUID();
    const claimed = await this.database.set(TABLES.segment, { id: segment.id, status: 'queued' }, { status: 'processing', attempts, runToken });
    if (!claimed.matched) return false;
    segment = { ...segment, status: 'processing', attempts, runToken };
    let stage = 'load';
    try {
      await this.process({ ...segment, runToken }, (next) => { stage = next; });
    } catch (error) {
      const query = { id: segment.id, status: 'processing' as const, runToken };
      if (error instanceof MemorySnapshotChanged || this.shutdown.signal.aborted) {
        await this.database.set(TABLES.segment, query, { status: 'queued', runToken: null, attempts: attempts - 1, runAfter: this.now() });
        return true;
      }
      const diagnostic = memoryDiagnostic(error, stage);
      this.logger.warn('segment=%d conversation=%s attempt=%d diagnostic=%s', segment.id, segment.conversationKey, attempts, JSON.stringify(diagnostic));
      const delay = RETRY_DELAYS_MS[attempts - 1];
      await this.database.set(TABLES.segment, query, delay === undefined
        ? { status: 'failed', runToken: null, lastError: diagnostic }
        : { status: 'queued', runToken: null, runAfter: this.now() + delay, lastError: diagnostic });
    }
    return true;
  }

  private async process(segment: ClaimedSegment, enter: (stage: string) => void): Promise<void> {
    const signal = this.shutdown.signal;
    let messages: MemoryMessage[] = [];
    let context: MemoryMessage[] = [];
    const profiles: MemoryProfile[] = [];
    await this.database.withTransaction(async (database) => {
      messages = await database.get(TABLES.message, { segmentId: segment.id }, { sort: { id: 'asc' } });
      context = messages.length ? (await database.get(TABLES.message, {
        conversationKey: segment.conversationKey, id: { $lt: messages[0]!.id },
      }, { sort: { id: 'desc' }, limit: CONTEXT_MESSAGES })).reverse() : [];
      const people = new Map([...context, ...messages].filter(message => !message.fromBot).map(message => [message.senderKey, message.senderName]));
      for (const [userKey, displayName] of people) profiles.push(await ensureProfile(database, userKey, displayName, this.now()));
    });
    const spoken = messages.filter((message) => !message.fromBot && meaningfulLength(message.text) >= 4);
    enter('filter');
    if (spoken.length < MIN_MEANINGFUL_MESSAGES) return this.complete(segment, { skipped: true, reason: `only ${spoken.length} meaningful messages` });
    if (new Set(spoken.map((message) => message.text.trim())).size < spoken.length * 0.3) return this.complete(segment, { skipped: true, reason: 'repeated messages' });

    enter('candidates');
    const candidates = await this.candidates(spoken, signal);
    const input: ExtractionInput = { platform: segment.conversationKey.split(':')[0]!, context, messages, candidates };

    enter('extract');
    const resolved = this.modelRuntime.resolve('memory.extract');
    const request = buildExtractionRequest(input, MAX_OUTPUT_TOKENS);
    const requestBytes = Buffer.byteLength(JSON.stringify(request));
    const contextSize = resolved.target?.model.contextSize ?? 0;
    if (contextSize && requestBytes / 2 + MAX_OUTPUT_TOKENS > contextSize) {
      throw new MemoryError('budget', `segment request of ${requestBytes} bytes exceeds the extraction model context of ${contextSize} tokens`);
    }
    const response = await this.modelRuntime.executeChat({
      workload: 'memory.extract', request,
      signal: AbortSignal.any([signal, AbortSignal.timeout(this.config.requestTimeoutMs)]),
    });

    enter('validate');
    const extraction = validateExtraction(parseExtraction(response.text), input);

    enter('embed');
    const texts = [...extraction.episodes.map((episode) => episode.summary), ...extraction.facts.filter((fact) => fact.op !== 'invalidate').map((fact) => fact.content)];
    const vectors = await this.embeddings.embedDocuments(texts, signal);

    enter('apply');
    await this.apply(segment, messages, extraction, vectors, profiles, [...context, ...messages].map(message => message.id));
  }

  /** The active facts of each speaker closest to what they said in this segment. */
  private async candidates(spoken: MemoryMessage[], signal: AbortSignal): Promise<Map<string, Pick<MemoryFact, 'id' | 'category' | 'content'>[]>> {
    const bySpeaker = new Map<string, string[]>();
    for (const message of spoken) bySpeaker.set(message.senderKey, [...bySpeaker.get(message.senderKey) ?? [], message.text]);
    const speakers = [...bySpeaker].sort((a, b) => b[1].length - a[1].length).slice(0, MAX_PARTICIPANTS);
    const result = new Map<string, Pick<MemoryFact, 'id' | 'category' | 'content'>[]>();
    for (const [userKey, texts] of speakers) {
      const facts = await this.database.get(TABLES.fact, { userKey, invalidAt: { $exists: false } });
      if (!facts.length) { result.set(userKey, []); continue; }
      const query = await this.embeddings.embedQuery(texts.join('\n').slice(-1500), signal);
      result.set(userKey, facts
        .map((fact) => ({ fact, score: similarity(query, fromVectorBuffer(fact.embedding)) }))
        .sort((a, b) => b.score - a.score).slice(0, CANDIDATES_PER_USER)
        .map(({ fact }) => ({ id: fact.id, category: fact.category, content: fact.content })));
    }
    return result;
  }

  private async apply(segment: ClaimedSegment, messages: MemoryMessage[], extraction: ValidatedExtraction, vectors: Float32Array[], profiles: MemoryProfile[], sourceIds: number[]) {
    const now = this.now();
    const byId = new Map(messages.map((message) => [message.id, message]));
    const base: MemorySensitivity = segment.conversationKey.split(':')[2] === 'private' ? 'private' : 'open';
    const sensitivity = (sensitive: boolean): MemorySensitivity => sensitive ? 'sensitive' : base;
    const model = this.embeddings.model;
    const counts = { add: 0, update: 0, invalidate: 0 };
    const sensitiveMessageIds = new Set<number>();
    const touchedUsers = new Set<string>();
    const rejected = extraction.rejected.map((item) => item.reason);
    let vectorIndex = 0;

    await this.database.withTransaction(async (database) => {
      const [current] = await database.get(TABLES.segment, { id: segment.id, status: 'processing', runToken: segment.runToken });
      this.shutdown.signal.throwIfAborted();
      if (!current) throw new MemorySnapshotChanged();
      await assertProfileRevisions(database, profiles);
      const sources = await database.get(TABLES.message, { id: sourceIds }, ['id']);
      if (sources.length !== sourceIds.length) throw new MemorySnapshotChanged();
      for (const episode of extraction.episodes) {
        const at = episode.keyMessageIds.map((id) => byId.get(id)!.at);
        const created = await database.create(TABLES.episode, {
          conversationKey: segment.conversationKey, segmentId: segment.id, participants: episode.participants,
          startAt: Math.min(...at), endAt: Math.max(...at), summary: episode.summary, keyMessageIds: episode.keyMessageIds,
          sensitivity: sensitivity(episode.sensitive), embedding: toVectorBuffer(vectors[vectorIndex++]!), embeddingModel: model, createdAt: now,
        });
        for (const userKey of episode.participants) {
          await database.create(TABLES.episodeParticipant, { episodeId: created.id, userKey });
          touchedUsers.add(userKey);
        }
        if (episode.sensitive) episode.keyMessageIds.forEach((id) => sensitiveMessageIds.add(id));
      }
      const handled = new Set<number>();
      for (const fact of extraction.facts) {
        if (fact.factId !== null && handled.has(fact.factId)) { rejected.push('fact changed twice in one segment'); if (fact.op !== 'invalidate') vectorIndex++; continue; }
        if (fact.factId !== null) handled.add(fact.factId);
        touchedUsers.add(fact.userKey);
        if (fact.sensitive) fact.evidence.forEach((id) => sensitiveMessageIds.add(id));
        if (fact.op === 'invalidate') {
          await database.set(TABLES.fact, { id: fact.factId! }, { invalidAt: now, invalidReason: 'contradicted', updatedAt: now });
          counts.invalidate++;
          continue;
        }
        const created = await database.create(TABLES.fact, {
          userKey: fact.userKey, content: fact.content, category: fact.category, importance: fact.importance,
          sensitivity: sensitivity(fact.sensitive), origin: fact.origin, sourceConversationKey: segment.conversationKey,
          sourceMessageIds: fact.evidence, validFrom: Math.max(...fact.evidence.map((id) => byId.get(id)!.at)),
          invalidAt: null, invalidReason: null, supersededBy: null, embedding: toVectorBuffer(vectors[vectorIndex++]!),
          embeddingModel: model, recallCount: 0, lastRecalledAt: null, createdAt: now, updatedAt: now,
        });
        if (fact.op === 'update') {
          await database.set(TABLES.fact, { id: fact.factId! }, { invalidAt: now, invalidReason: 'superseded', supersededBy: created.id, updatedAt: now });
        }
        counts[fact.op]++;
      }
      if (sensitiveMessageIds.size) await database.set(TABLES.message, { id: [...sensitiveMessageIds] }, { sensitivity: 'sensitive' });
      const names = new Map(messages.filter(message => !message.fromBot).map(message => [message.senderKey, message.senderName]));
      for (const userKey of touchedUsers) await invalidateProfile(database, userKey, names.get(userKey) ?? '', now);
      const rejectedReasons: Record<string, number> = {};
      for (const reason of rejected) rejectedReasons[reason] = (rejectedReasons[reason] ?? 0) + 1;
      await this.complete(segment, { episodes: extraction.episodes.length, facts: counts, rejected: rejected.length, rejectedReasons }, database);
    });
  }

  private async complete(segment: ClaimedSegment, outcome: Record<string, unknown> & { skipped?: boolean }, database = this.database): Promise<void> {
    this.shutdown.signal.throwIfAborted();
    const result = await database.set(TABLES.segment, { id: segment.id, status: 'processing', runToken: segment.runToken }, {
      status: outcome.skipped ? 'skipped' : 'done', runToken: null, processedAt: this.now(), outcome, lastError: null,
    });
    if (!result.matched) throw new MemorySnapshotChanged();
  }
}
