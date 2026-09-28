import { h, type Fragment } from 'koishi';
import type { NativeFeatureReply } from '../../types/native-feature-chat.js';

/** The transport payload and its model-only representation have separate owners. */
export function featureReply(reply: Fragment, contextText: string): NativeFeatureReply {
  if (!contextText.trim()) throw new Error('Feature reply requires model context.');
  return { reply, contextText };
}

export function featureText(text: string): NativeFeatureReply {
  return featureReply(h.text(text), text);
}

/** Serialize a plugin's public display view, never its upstream response. */
export function featureViewText(title: string, view: unknown, notice: string | null = ''): string {
  return [title, JSON.stringify(view), notice].filter(Boolean).join('\n');
}

export function resolveFeatureReply(reply: NativeFeatureReply | string): NativeFeatureReply {
  return typeof reply === 'string' ? featureText(reply) : reply;
}

/** Preserve the public failure reason in the same delivery contract. */
export function featureFailure(reply: NativeFeatureReply | string): NativeFeatureReply {
  return { ...resolveFeatureReply(reply), success: false };
}
