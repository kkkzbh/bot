import { describe, expect, it, vi } from 'vitest';

vi.mock('koishi', () => ({
  h: (...args: unknown[]) => args,
}));

import { normalizeStructuredReplyForDelivery } from '../src/plugins/reply/pipeline/normalizer.js';

const deliver = (...contents: string[]) => normalizeStructuredReplyForDelivery({
  decision: 'reply',
  outbound_messages: contents.map((content) => ({ type: 'message' as const, content })),
}).outbound_messages?.map((message) => ('content' in message ? message.content : null));

describe('structured reply delivery normalization', () => {
  it('sends short blank-line separated chat paragraphs as separate messages', () => {
    expect(deliver('……是吗\n\n那段钢琴确实改了很多遍')).toEqual(['……是吗', '那段钢琴确实改了很多遍']);
  });

  it('keeps lists, long paragraphs and single-newline text in one message', () => {
    const list = '电钢琴\n\n- 占地小\n- 可戴耳机';
    const long = `${'很长的一段话'.repeat(20)}\n\n补一句`;
    expect(deliver(list)).toHaveLength(1);
    expect(deliver(long)).toEqual([long]);
    expect(deliver('第一行\n第二行')).toEqual(['第一行\n第二行']);
  });

  it('does not split past the four-message delivery limit', () => {
    expect(deliver('一', '二', '三', '四\n\n五')).toEqual(['一', '二', '三', '四\n\n五']);
    expect(deliver('一\n\n二', '三', '四')).toEqual(['一', '二', '三', '四']);
  });
});
