import { describe, expect, it } from 'vitest';
import { ownsQqReplyTransport } from '../../../src/plugins/reply/native-invocation.js';

describe('native scheduled delivery ownership', () => {
  it('leaves native scheduled context and delivery with ChatLuna', () => {
    expect(ownsQqReplyTransport({ source: { kind: 'trigger' } })).toBe(false);
  });
  it('keeps QQ transport for incoming conversations', () => {
    expect(ownsQqReplyTransport()).toBe(true);
    expect(ownsQqReplyTransport({ source: { kind: 'qqbot' } })).toBe(true);
  });
});
