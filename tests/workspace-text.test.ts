import { expect, it } from 'vitest';
// @ts-expect-error The workspace bridge runs as plain Node.js inside the image.
import { decodeText } from '../docker/agent-workspace/text.mjs';

it('preserves readable UTF-8 text and line breaks', () => {
  const text = '\ufeff中文说明\n\tsecond line\r\n';
  expect(decodeText(Buffer.from(text))).toBe(text);
  expect(decodeText(Buffer.alloc(0))).toBe('');
});

it('rejects malformed and binary bytes before text read or edit', () => {
  for (const bytes of [[0xff, 0xd8, 0xff], [0x61, 0, 0x62], [0x61, 0xc3, 0x28]]) {
    expect(() => decodeText(Buffer.from(bytes))).toThrow();
  }
});
