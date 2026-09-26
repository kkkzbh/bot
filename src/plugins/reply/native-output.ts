import { randomUUID } from 'node:crypto';
import { encodeChatReplyV1 } from './pipeline/chat-reply-v1.js';

/** Native text and tool replies share chat-line splitting and typed block delivery. */
export function nativeOutputForDelivery(message: { content?: unknown; [key: string]: unknown }) {
  if (typeof message.content !== 'string' || !message.content.trim() || message.content.startsWith('CHAT_REPLY_V1 ')) return message;
  return { ...message, content: encodeChatReplyV1({
    decision: 'reply', outbound_messages: [{ type: 'message', content: message.content }],
  }, randomUUID().replaceAll('-', '').slice(0, 16)) };
}
