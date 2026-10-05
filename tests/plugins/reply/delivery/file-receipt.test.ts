import { expect, it } from 'vitest';
import { fileUploadReceipt } from '../../../../src/plugins/reply/delivery/file-receipt.js';
it('accepts the OneBot file acknowledgment without inventing a chat message id', () => {
  expect(fileUploadReceipt([''], 'turn', 2)).toEqual(['file-upload-ack:turn:2']);
});
it.each([[], undefined, [undefined]])('rejects an absent upload acknowledgment: %j', (value) => {
  expect(() => fileUploadReceipt(value, 'turn', 0)).toThrow('acknowledgment');
});
