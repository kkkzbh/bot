import {
  resolveChatLunaRoomLike,
  type QqbotChatLunaContextOptionsLike,
} from '../../../shared/chatluna/conversation.js';
import { trimOptionalText } from '../../../shared/values.js';

type MiddlewareContextLike = {
  options?: QqbotChatLunaContextOptionsLike;
};

export function serializeReplyPlanRawOutput(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw)) {
    try {
      return JSON.stringify(raw, null, 2);
    } catch {
      return String(raw);
    }
  }
  if (raw && typeof raw === 'object') {
    try {
      return JSON.stringify(raw, null, 2);
    } catch {
      return String(raw);
    }
  }
  return String(raw ?? '');
}

export function formatStructuredLogBlock(label: string, payload: unknown): string {
  return `${label}\n${serializeReplyPlanRawOutput(payload)}`;
}

export function buildReplyPlanDebugPayload(
  context: MiddlewareContextLike,
  details: Record<string, unknown>,
): Record<string, unknown> {
  const room = resolveChatLunaRoomLike(context.options);
  return {
    conversationId: trimOptionalText(room?.conversationId) ?? null,
    roomModel: trimOptionalText(room?.model) ?? null,
    preset: trimOptionalText(room?.preset) ?? null,
    ...details,
  };
}
