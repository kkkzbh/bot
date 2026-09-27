import type { Session } from 'koishi';

export interface SessionMessageMedia {
  type: string;
  description: string;
}

export interface SessionMessageContent {
  text: string;
  media: SessionMessageMedia[];
}

const MEDIA_TYPES = new Set(['img', 'image', 'audio', 'video', 'file']);

/** Plain text plus media placeholders of an incoming message, as stored in message pools. */
export function readSessionMessageContent(session: Pick<Session, 'elements'>): SessionMessageContent {
  const elements = session.elements ?? [];
  const text = elements.filter(element => element.type === 'text')
    .map(element => String(element.attrs.content)).join('').trim();
  const media = elements.filter(element => MEDIA_TYPES.has(element.type))
    .map(element => ({ type: element.type, description: String(element.attrs.alt ?? element.attrs.title ?? element.attrs.name ?? '').slice(0, 500) }));
  return { text, media };
}
