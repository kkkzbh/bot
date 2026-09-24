import { casualizeChatPunctuation, sanitizeStructuredReplyText } from '../../shared/outbound/index.js';
import type { StructuredReply, StructuredReplyMessage } from './types.js';

export class StructuredReplyDeliverabilityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StructuredReplyDeliverabilityError';
  }
}

function normalizeMessage(message: StructuredReplyMessage): StructuredReplyMessage {
  if (message.type === 'image') {
    const assetRef = message.assetRef.trim();
    const alt = sanitizeStructuredReplyText(message.alt, 'image_alt');
    if (!assetRef || !alt) {
      throw new StructuredReplyDeliverabilityError('image requires a usable assetRef and alt text.');
    }
    return { ...message, assetRef, alt };
  }

  const kind = message.type === 'meme' ? 'meme' : message.type;
  const sanitized = sanitizeStructuredReplyText(message.content, kind);
  const content = message.type === 'message' ? casualizeChatPunctuation(sanitized) : sanitized;
  if (!content) {
    throw new StructuredReplyDeliverabilityError(`${message.type} requires user-visible content.`);
  }
  return { ...message, content };
}

const MAX_OUTBOUND_MESSAGES = 4;
const MAX_CHAT_PARAGRAPHS = 3;
const MAX_CHAT_PARAGRAPH_LENGTH = 80;
const BLOCK_SYNTAX_PATTERN = /^\s*(?:[-*•>]|\d+[.)、]|```)/m;

// Models often put two chat utterances in one message separated by a blank
// line; in IM that reads as separate sends, so deliver them that way.
function splitChatParagraphs(message: StructuredReplyMessage): StructuredReplyMessage[] {
  if (message.type !== 'message') return [message];
  const paragraphs = message.content.split(/\n\s*\n/).map((part) => part.trim()).filter(Boolean);
  if (
    paragraphs.length < 2
    || paragraphs.length > MAX_CHAT_PARAGRAPHS
    || paragraphs.some((part) => part.length > MAX_CHAT_PARAGRAPH_LENGTH || BLOCK_SYNTAX_PATTERN.test(part))
  ) {
    return [message];
  }
  return paragraphs.map((content) => ({ ...message, content }));
}

function expandChatParagraphs(messages: StructuredReplyMessage[]): StructuredReplyMessage[] {
  const expanded: StructuredReplyMessage[] = [];
  messages.forEach((message, index) => {
    const parts = splitChatParagraphs(message);
    const remaining = messages.length - index - 1;
    expanded.push(...(expanded.length + parts.length + remaining <= MAX_OUTBOUND_MESSAGES ? parts : [message]));
  });
  return expanded;
}

export function normalizeStructuredReplyForDelivery(reply: StructuredReply): StructuredReply {
  if (reply.decision === 'no_reply') {
    return { decision: 'no_reply', outbound_messages: null };
  }

  const raw = reply.outbound_messages ?? [];
  const messages = (raw.length <= MAX_OUTBOUND_MESSAGES ? expandChatParagraphs(raw) : raw).map(normalizeMessage);
  if (messages.length < 1 || messages.length > MAX_OUTBOUND_MESSAGES) {
    throw new StructuredReplyDeliverabilityError('reply requires one to four deliverable messages.');
  }

  return {
    decision: 'reply',
    outbound_messages: messages,
  };
}
