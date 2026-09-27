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
}

export interface MemoryConfig {
  retentionDays: number;
}

/** A bot reply whose visible text QQ confirmed, after history reconciliation. */
export interface ReplyDeliveredEvent {
  runId: string;
  conversationKey: string;
  speakerIds: string[];
  text: string;
  deliveredAt: number;
}

declare module 'koishi' {
  interface Tables {
    memory_message: MemoryMessage;
  }
  interface Events {
    'qqbot/reply-delivered'(event: ReplyDeliveredEvent): void;
  }
}
