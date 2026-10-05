import { describe, expect, it, vi } from 'vitest';

vi.mock('koishi', () => ({
  h: (...args: unknown[]) => args,
}));

import { normalizeStructuredReplyForDelivery } from '../../../../src/plugins/reply/pipeline/normalizer.js';

const deliver = (...contents: string[]) => normalizeStructuredReplyForDelivery({
  decision: 'reply',
  outbound_messages: contents.map((content) => ({ type: 'message' as const, content })),
}).outbound_messages?.map((message) => ('content' in message ? message.content : null));

describe('structured reply delivery normalization', () => {
  it.each(['\n', '\n\n', '\r\n', '\r'])('sends each chat line separately with separator %j', (separator) => {
    expect(deliver(`我愿意听${separator}你可以慢慢讲`)).toEqual(['我愿意听', '你可以慢慢讲']);
  });

  it('uses the message type to preserve multiline blocks and split chat regardless of length', () => {
    const long = '很长的一段话'.repeat(20);
    const block = '电钢琴\n占地小\n可戴耳机';
    expect(normalizeStructuredReplyForDelivery({
      decision: 'reply',
      outbound_messages: [
        { type: 'message', content: `${long}\n补一句` },
        { type: 'structured_block', content: block },
      ],
    }).outbound_messages).toEqual([
      { type: 'message', content: long },
      { type: 'message', content: '补一句' },
      { type: 'structured_block', content: block },
    ]);
  });

  it('validates the four-message limit after splitting chat lines', () => {
    expect(() => deliver('一', '二', '三', '四\n五')).toThrow('one to four deliverable messages');
    expect(deliver('一\n二', '三', '四')).toEqual(['一', '二', '三', '四']);
  });
});
