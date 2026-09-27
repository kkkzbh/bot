import type { Context } from 'koishi';
import type { MemoryEpisode, MemoryFact, MemoryFactCategory, MemoryMessage, MemorySensitivity } from '../../types/memory.js';
import { memoryVisibility, type MemoryAccess, type MemoryVisibility } from './access.js';
import { fromVectorBuffer, similarity, toVectorBuffer, type EmbeddingClient } from './embedding-client.js';
import { bm25Scores } from './lexical.js';
import { assertProfileRevisions, ensureProfile, invalidateProfile } from './state.js';
import { TABLES } from './schema.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const EPISODE_CANDIDATES = 500;
const LOG_CANDIDATES = 4000;
const DUPLICATE_SIMILARITY = 0.92;

export interface Ranked<T> {
  item: T;
  score: number;
  visibility: Exclude<MemoryVisibility, 'hidden'>;
}

export interface LogHit extends Ranked<MemoryMessage> {
  /** Private text the extraction has not yet checked for sensitive content. */
  unreviewed: boolean;
}

export interface SearchOptions {
  limit: number;
  minScore: number;
}

/**
 * Semantic similarity dominates when a query vector exists; lexical overlap catches names and numbers;
 * a small prior favors important and recent items. Without a vector the lexical score carries the rank.
 */
export function blendScore(semantic: number | null, lexical: number, prior: number): number {
  return semantic === null ? 0.8 * lexical + 0.2 * prior : 0.65 * semantic + 0.25 * lexical + 0.1 * prior;
}

function recency(at: number, now: number): number {
  return Math.exp(-Math.max(0, now - at) / (180 * DAY_MS));
}

/** Reads and writes L1–L3 for retrieval, tools and user commands. */
export class MemoryStore {
  constructor(
    private readonly database: Context['database'],
    private readonly queryEmbeddings: EmbeddingClient,
    private readonly documentEmbeddings: EmbeddingClient,
    private readonly now: () => number = Date.now,
  ) {}

  async access(input: Omit<MemoryAccess, 'privateOpen'>): Promise<MemoryAccess> {
    const [setting] = await this.database.get(TABLES.userSetting, { userKey: input.requesterKey });
    return { ...input, privateOpen: setting?.privateOpen ?? false };
  }

  /** The query vector, or the failure that forces a lexical-only search. */
  async embedQuery(text: string): Promise<{ vector: Float32Array | null; error: unknown }> {
    if (!text.trim() || !this.queryEmbeddings.configured) return { vector: null, error: null };
    try {
      return { vector: await this.queryEmbeddings.embedQuery(text), error: null };
    } catch (error) {
      return { vector: null, error };
    }
  }

  async profiles(userKeys: readonly string[]) {
    if (!userKeys.length) return [];
    return this.database.get(TABLES.profile, { userKey: [...userKeys] });
  }

  /** Private-chat metadata has the same owner/opt-in boundary as private content. */
  async lastPrivateChatAt(access: MemoryAccess): Promise<number | null> {
    if (!access.isDirect && !access.privateOpen) return null;
    const [message] = await this.database.get(TABLES.message, {
      senderKey: access.requesterKey, isDirect: true,
    }, { sort: { at: 'desc' }, limit: 1 });
    return message?.at ?? null;
  }

  async searchFacts(access: MemoryAccess, userKeys: readonly string[], query: string, vector: Float32Array | null, options: SearchOptions): Promise<Ranked<MemoryFact>[]> {
    if (!userKeys.length) return [];
    const facts = await this.database.get(TABLES.fact, { userKey: [...userKeys], invalidAt: { $exists: false } });
    const now = this.now();
    return this.rank(facts, query, vector, (fact) => fact.content, (fact) => fact.embedding,
      (fact) => (fact.importance / 5) * recency(fact.validFrom, now),
      (fact) => memoryVisibility({ sensitivity: fact.sensitivity, conversationKey: fact.sourceConversationKey, ownerKeys: [fact.userKey] }, access),
      options);
  }

  /** Episodes of this conversation, plus other conversations' episodes the requester took part in. */
  async searchEpisodes(access: MemoryAccess, query: string, vector: Float32Array | null, options: SearchOptions): Promise<Ranked<MemoryEpisode>[]> {
    const local = await this.database.get(TABLES.episode, { conversationKey: access.conversationKey }, { sort: { endAt: 'desc' }, limit: EPISODE_CANDIDATES });
    const links = await this.database.get(TABLES.episodeParticipant, { userKey: access.requesterKey }, { sort: { episodeId: 'desc' }, limit: EPISODE_CANDIDATES });
    const known = new Set(local.map((episode) => episode.id));
    const remoteIds = links.map((link) => link.episodeId).filter((id) => !known.has(id));
    const remote = remoteIds.length ? await this.database.get(TABLES.episode, { id: remoteIds }) : [];
    const now = this.now();
    return this.rank([...local, ...remote], query, vector, (episode) => episode.summary, (episode) => episode.embedding,
      (episode) => recency(episode.endAt, now),
      (episode) => memoryVisibility({ sensitivity: episode.sensitivity, conversationKey: episode.conversationKey, ownerKeys: episode.participants }, access),
      options);
  }

  /** Raw messages: all of this conversation, and elsewhere only the requester's own words and the bot's replies to them. */
  async searchLog(access: MemoryAccess, input: { query?: string; speakerKey?: string; days: number; limit: number }): Promise<LogHit[]> {
    const since = this.now() - input.days * DAY_MS;
    const local = await this.database.get(TABLES.message, {
      conversationKey: access.conversationKey, at: { $gte: since }, ...(input.speakerKey ? { senderKey: input.speakerKey } : {}),
    }, { sort: { at: 'desc' }, limit: LOG_CANDIDATES });
    let remote: MemoryMessage[] = [];
    if (!input.speakerKey || input.speakerKey === access.requesterKey) {
      const elsewhere = { conversationKey: { $ne: access.conversationKey }, at: { $gte: since } };
      const [own, replies] = await Promise.all([
        this.database.get(TABLES.message, { ...elsewhere, senderKey: access.requesterKey }, { sort: { at: 'desc' }, limit: LOG_CANDIDATES }),
        input.speakerKey ? [] : this.database.get(TABLES.message, { ...elsewhere, fromBot: true }, { sort: { at: 'desc' }, limit: LOG_CANDIDATES }),
      ]);
      remote = [...own, ...replies.filter((reply) => reply.replyToUserKeys.includes(access.requesterKey))];
    }
    const candidates = [...local, ...remote];
    const lexical = input.query?.trim() ? bm25Scores(input.query, candidates.map((message) => message.text)) : null;
    const hits = candidates
      .map((item, index) => ({
        item, score: lexical ? lexical[index]! : item.at / this.now(),
        visibility: memoryVisibility({ sensitivity: item.sensitivity, conversationKey: item.conversationKey, ownerKeys: [access.requesterKey] }, access),
      }))
      .filter((hit): hit is Ranked<MemoryMessage> => hit.visibility !== 'hidden' && (!lexical || hit.score > 0))
      .sort((a, b) => b.score - a.score || b.item.at - a.item.at)
      .slice(0, input.limit);
    const pending = await this.pendingSegments(hits
      .filter((hit) => !access.isDirect && hit.visibility === 'content' && hit.item.conversationKey !== access.conversationKey && hit.item.sensitivity === 'private')
      .map((hit) => hit.item.segmentId));
    return hits.map((hit) => ({
      ...hit,
      unreviewed: !access.isDirect && hit.visibility === 'content' && hit.item.conversationKey !== access.conversationKey
        && hit.item.sensitivity === 'private' && (hit.item.segmentId === null || pending.has(hit.item.segmentId)),
    }));
  }

  /** Stores a fact the requester asked to keep, replacing a near-identical active one. */
  async remember(access: MemoryAccess, input: { content: string; category: MemoryFactCategory; sensitive: boolean; displayName: string }): Promise<{ fact: MemoryFact; replaced: number | null }> {
    let revision!: Awaited<ReturnType<typeof ensureProfile>>;
    await this.database.withTransaction(async (database) => {
      revision = await ensureProfile(database, access.requesterKey, input.displayName, this.now());
    });
    const [vector] = await this.documentEmbeddings.embedDocuments([input.content]);
    const now = this.now();
    const sensitivity: MemorySensitivity = input.sensitive ? 'sensitive' : access.isDirect ? 'private' : 'open';
    let fact!: MemoryFact;
    let replaced: number | null = null;
    await this.database.withTransaction(async (database) => {
      await assertProfileRevisions(database, [revision]);
      const active = await database.get(TABLES.fact, { userKey: access.requesterKey, invalidAt: { $exists: false } });
      const duplicate = active
        .map((fact) => ({ fact, score: similarity(vector!, fromVectorBuffer(fact.embedding)) }))
        .filter(({ score }) => score >= DUPLICATE_SIMILARITY)
        .sort((a, b) => b.score - a.score)[0]?.fact;
      replaced = duplicate?.id ?? null;
      fact = await database.create(TABLES.fact, {
        userKey: access.requesterKey, content: input.content, category: input.category, importance: 4, sensitivity,
        origin: 'agent_tool', sourceConversationKey: access.conversationKey, sourceMessageIds: [], validFrom: now,
        invalidAt: null, invalidReason: null, supersededBy: null, embedding: toVectorBuffer(vector!),
        embeddingModel: this.documentEmbeddings.model, recallCount: 0, lastRecalledAt: null, createdAt: now, updatedAt: now,
      });
      if (duplicate) {
        await database.set(TABLES.fact, { id: duplicate.id }, { invalidAt: now, invalidReason: 'superseded', supersededBy: fact.id, updatedAt: now });
      }
      await invalidateProfile(database, access.requesterKey, input.displayName, now);
    });
    return { fact, replaced };
  }

  /** Invalidates one of the requester's own active facts; false when it is not theirs or already gone. */
  async forget(requesterKey: string, factId: number): Promise<boolean> {
    let forgotten = false;
    await this.database.withTransaction(async (database) => {
      const [fact] = await database.get(TABLES.fact, { id: factId, userKey: requesterKey, invalidAt: { $exists: false } });
      if (!fact) return;
      const now = this.now();
      await database.set(TABLES.fact, { id: factId }, { invalidAt: now, invalidReason: 'user_request', updatedAt: now });
      await invalidateProfile(database, requesterKey, '', now);
      forgotten = true;
    });
    return forgotten;
  }

  async activeFacts(userKey: string): Promise<MemoryFact[]> {
    return this.database.get(TABLES.fact, { userKey, invalidAt: { $exists: false } }, { sort: { importance: 'desc', validFrom: 'desc', id: 'desc' } });
  }

  async setPrivateOpen(userKey: string, privateOpen: boolean): Promise<void> {
    await this.database.upsert(TABLES.userSetting, [{ userKey, privateOpen, updatedAt: this.now() }]);
  }

  /** Removes everything remembered about a user: facts, profile, settings, their episodes and raw messages. */
  async forgetUser(userKey: string): Promise<{ facts: number; episodes: number; messages: number }> {
    let counts = { facts: 0, episodes: 0, messages: 0 };
    await this.database.withTransaction(async (database) => {
      const links = await database.get(TABLES.episodeParticipant, { userKey });
      const episodeIds = [...new Set(links.map((link) => link.episodeId))];
      const affectedParticipants = episodeIds.length
        ? await database.get(TABLES.episodeParticipant, { episodeId: episodeIds }) : [];
      const replies = (await database.get(TABLES.message, { fromBot: true }, ['id', 'replyToUserKeys']))
        .filter((reply) => reply.replyToUserKeys.length === 1 && reply.replyToUserKeys[0] === userKey);
      const facts = await database.remove(TABLES.fact, { userKey });
      if (episodeIds.length) {
        await database.remove(TABLES.episodeParticipant, { episodeId: episodeIds });
        await database.remove(TABLES.episode, { id: episodeIds });
        const others = [...new Set(affectedParticipants.map(link => link.userKey).filter(key => key !== userKey))];
        if (others.length) for (const profile of await database.get(TABLES.profile, { userKey: others })) {
          await invalidateProfile(database, profile.userKey, '', this.now());
        }
      }
      const own = await database.remove(TABLES.message, { senderKey: userKey });
      const answered = replies.length ? await database.remove(TABLES.message, { id: replies.map((reply) => reply.id) }) : { removed: 0 };
      await database.remove(TABLES.profile, { userKey });
      await database.remove(TABLES.userSetting, { userKey });
      counts = { facts: facts.removed ?? 0, episodes: episodeIds.length, messages: (own.removed ?? 0) + (answered.removed ?? 0) };
    });
    return counts;
  }

  async markRecalled(factIds: readonly number[]): Promise<void> {
    if (!factIds.length) return;
    const now = this.now();
    for (const fact of await this.database.get(TABLES.fact, { id: [...factIds] }, ['id', 'recallCount'])) {
      await this.database.set(TABLES.fact, { id: fact.id }, { recallCount: fact.recallCount + 1, lastRecalledAt: now });
    }
  }

  private async pendingSegments(ids: Array<number | null>): Promise<Set<number>> {
    const unique = [...new Set(ids.filter((id): id is number => id !== null))];
    if (!unique.length) return new Set();
    const segments = await this.database.get(TABLES.segment, { id: unique }, ['id', 'status']);
    return new Set(segments.filter((segment) => segment.status !== 'done' && segment.status !== 'skipped').map((segment) => segment.id));
  }

  private rank<T>(
    items: T[], query: string, vector: Float32Array | null, text: (item: T) => string, embedding: (item: T) => ArrayBuffer,
    prior: (item: T) => number, visibility: (item: T) => MemoryVisibility, options: SearchOptions,
  ): Ranked<T>[] {
    const visible = items.map((item) => ({ item, visibility: visibility(item) })).filter((entry) => entry.visibility !== 'hidden');
    const lexical = bm25Scores(query, visible.map((entry) => text(entry.item)));
    return visible
      .map((entry, index) => ({
        item: entry.item,
        visibility: entry.visibility as Ranked<T>['visibility'],
        score: blendScore(vector ? similarity(vector, fromVectorBuffer(embedding(entry.item))) : null, lexical[index]!, prior(entry.item)),
      }))
      .filter((entry) => entry.score >= options.minScore)
      .sort((a, b) => b.score - a.score)
      .slice(0, options.limit);
  }
}
