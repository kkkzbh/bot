import { expect, it } from 'vitest';
import { DialogueEventFeed } from '../../../src/plugins/shared/dialogue-events.js';
it('bounds live display history and signals a missed cursor without confusing model and send completion', () => {
  const feed = new DialogueEventFeed();
  for (let i = 0; i < 1200; i++)
    feed.publish({
      requestId: 'r',
      conversationId: 'c',
      itemId: 'm',
      type: 'text_delta',
      text: 'part',
    });
  const page = feed.read(1);
  expect(page.truncated).toBe(true);
  expect(page.entries).toHaveLength(200);
  expect(page.entries[0].cursor).toBe(201);
  feed.publish({
    requestId: 'r',
    conversationId: 'c',
    itemId: 'm',
    type: 'compute_complete',
    elapsedMs: 20,
  });
  feed.publish({
    requestId: 'r',
    conversationId: 'c',
    itemId: 's',
    type: 'speech_confirmed',
    elapsedMs: 30,
    text: 'hello',
  });
  expect(feed.read(1200).entries.map((event) => event.type)).toEqual([
    'compute_complete',
    'speech_confirmed',
  ]);
});
