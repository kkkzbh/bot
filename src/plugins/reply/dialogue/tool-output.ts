import { isBaseMessage, isToolMessage, type MessageContent } from '@langchain/core/messages';

/** Preserve typed tool media; only textual output participates in excerpting. */
export async function toolObservationContent(
  result: unknown,
  archive: (text: string) => Promise<string>,
): Promise<MessageContent> {
  const message = isBaseMessage(result) && isToolMessage(result) ? result : undefined;
  const output = message ? message.content : result;
  const excerpt = async (text: string) => text.length > 16000
    ? JSON.stringify({ excerpt: text.slice(0, 8000), truncated: true, artifactRef: await archive(text) })
    : text;
  if (Array.isArray(output) && message) {
    return Promise.all(output.map(async (part) => typeof part === 'string'
      ? { type: 'text' as const, text: await excerpt(part) }
      : part.type === 'text' && typeof part.text === 'string'
        ? { ...part, text: await excerpt(part.text) }
        : part));
  }
  return excerpt(typeof output === 'string' ? output : JSON.stringify(output));
}
