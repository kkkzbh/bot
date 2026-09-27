import 'koishi';
import type { SessionMessageMedia } from '../plugins/shared/session/message-content.js';

/** Where a memory may surface: open everywhere, private and sensitive stay out of group replies by default. */
export type MemorySensitivity = 'open' | 'private' | 'sensitive';

/** L1: one raw message of a conversation the bot is in, kept for the retention window. */
export interface MemoryMessage {
  id: number;
  /** `<platform>:<selfId>:group:<id>` or `<platform>:<selfId>:private:<userId>`, the reply queue key. */
  conversationKey: string;
  isDirect: boolean;
  platformMessageId: string;
  /** `<platform>:<userId>`, stable across conversations. */
  senderKey: string;
  senderName: string;
  fromBot: boolean;
  /** For bot messages: the users the reply answered. */
  replyToUserKeys: string[];
  at: number;
  text: string;
  media: SessionMessageMedia[];
  sensitivity: MemorySensitivity;
  /** The extraction segment of an enabled conversation; null elsewhere. */
  segmentId: number | null;
}

export type MemorySegmentStatus = 'open' | 'queued' | 'processing' | 'done' | 'skipped' | 'failed';
export type MemorySegmentTrigger = 'window' | 'expiry';

/** A run of L1 messages extracted together into L2 episodes and L3 facts. */
export interface MemorySegment {
  id: number;
  runToken: string | null;
  conversationKey: string;
  status: MemorySegmentStatus;
  trigger: MemorySegmentTrigger | null;
  tokenCount: number;
  messageCount: number;
  firstAt: number;
  lastAt: number;
  closedAt: number | null;
  runAfter: number | null;
  processedAt: number | null;
  attempts: number;
  /** Accepted and rejected operation counts with rejection reasons. */
  outcome: Record<string, unknown> | null;
  lastError: Record<string, unknown> | null;
}

/** L2: what happened in a segment, searchable by its participants across conversations. */
export interface MemoryEpisode {
  id: number;
  conversationKey: string;
  segmentId: number;
  participants: string[];
  startAt: number;
  endAt: number;
  summary: string;
  keyMessageIds: number[];
  sensitivity: MemorySensitivity;
  embedding: ArrayBuffer;
  embeddingModel: string;
  createdAt: number;
}

export interface MemoryEpisodeParticipant {
  id: number;
  episodeId: number;
  userKey: string;
}

export type MemoryFactCategory = 'identity' | 'preference' | 'fact' | 'plan' | 'relation' | 'event';
export type MemoryFactOrigin = 'self_statement' | 'explicit_request' | 'agent_tool';

/** L3: one atomic fact about a user; superseded facts stay with their invalidation. */
export interface MemoryFact {
  id: number;
  userKey: string;
  content: string;
  category: MemoryFactCategory;
  importance: number;
  sensitivity: MemorySensitivity;
  origin: MemoryFactOrigin;
  sourceConversationKey: string;
  sourceMessageIds: number[];
  validFrom: number;
  invalidAt: number | null;
  invalidReason: string | null;
  supersededBy: number | null;
  embedding: ArrayBuffer;
  embeddingModel: string;
  recallCount: number;
  lastRecalledAt: number | null;
  createdAt: number;
  updatedAt: number;
}

/** L3 profile; rebuilt from facts when marked dirty. */
export interface MemoryProfile {
  userKey: string;
  revision: string;
  displayName: string;
  profile: string;
  relationship: string;
  dirty: boolean;
  updatedAt: number;
}

/** Per-user choices about how their memory surfaces. */
export interface MemoryUserSetting {
  userKey: string;
  /** Whether content from their private chat may appear in group replies they ask for. */
  privateOpen: boolean;
  updatedAt: number;
}

/** State of a periodic maintenance job. */
export interface MemoryMaintenance {
  key: string;
  lastRunAt: number | null;
  lastResult: Record<string, unknown> | null;
  lastError: Record<string, unknown> | null;
}

export interface MemoryConfig {
  retentionDays: number;
  groupAllowlist: string[];
  privateEnabled: boolean;
  dailyBudget: number;
  windowMinTokens: number;
  windowMaxTokens: number;
  globalDailyLimit: number;
  nightlyHour: number;
  expiryDays: number;
  requestTimeoutMs: number;
  consolidationIntervalDays: number;
  maxActiveFacts: number;
  embeddingBaseUrl: string;
  embeddingApiKey: string;
  embeddingModel: string;
}

/** A bot reply whose visible text QQ confirmed, after history reconciliation. */
export interface ReplyDeliveredEvent {
  runId: string;
  conversationKey: string;
  speakerIds: string[];
  text: string;
  deliveredAt: number;
}

export class MemoryError extends Error {
  constructor(readonly stage: string, message: string, readonly detail: Record<string, unknown> = {}, options?: ErrorOptions) {
    super(message, options);
    this.name = 'MemoryError';
  }
}

declare module 'koishi' {
  interface Tables {
    memory_message: MemoryMessage;
    memory_segment: MemorySegment;
    memory_episode: MemoryEpisode;
    memory_episode_participant: MemoryEpisodeParticipant;
    memory_fact: MemoryFact;
    memory_profile: MemoryProfile;
    memory_user_setting: MemoryUserSetting;
    memory_maintenance: MemoryMaintenance;
  }
  interface Events {
    'qqbot/reply-delivered'(event: ReplyDeliveredEvent): void;
  }
}
