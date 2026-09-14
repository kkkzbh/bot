export type DialogueLiveEvent = {
  requestId: string;
  conversationId: string;
  itemId: string;
} & (
  | { type: 'text_delta'; text: string }
  | { type: 'model_complete'; round: number; elapsedMs: number }
  | { type: 'tool_start' | 'tool_complete'; name: string }
  | { type: 'speech_confirmed'; text: string; elapsedMs: number }
  | { type: 'compute_complete'; elapsedMs: number }
  | { type: 'failed'; text: string }
);

/** Bounded, ephemeral display feed. Durable output items live in DialogueStore. */
export class DialogueEventFeed {
  private cursor = 0;
  private entries: Array<DialogueLiveEvent & { cursor: number; time: number }> =
    [];
  publish(event: DialogueLiveEvent): void {
    this.entries.push({
      ...event,
      ...('text' in event ? { text: event.text.slice(0, 4000) } : {}),
      cursor: ++this.cursor,
      time: Date.now(),
    });
    if (this.entries.length > 1000)
      this.entries.splice(0, this.entries.length - 1000);
  }
  read(after: number) {
    const entries = this.entries
      .filter((event) => event.cursor > after)
      .slice(0, 200);
    return {
      entries,
      nextCursor: entries.at(-1)?.cursor ?? this.cursor,
      truncated: after > 0 && after < (this.entries[0]?.cursor ?? 1) - 1,
    };
  }
}
export const dialogueEvents = new DialogueEventFeed();

export const dialogueHealth: { state: 'starting' | 'migrating' | 'ready' | 'failed' | 'stopped' } = { state: 'starting' };
