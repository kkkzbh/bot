import { HumanMessage } from '@langchain/core/messages';
import { expect, it } from 'vitest';
import { includeAttachmentReferences } from '../../../../src/plugins/reply/dialogue/attachment-input.js';

it('keeps the original image and exposes its archived handle to the model', () => {
  const image = { type: 'image_url', image_url: { url: 'https://example.com/image.png' } };
  const message = new HumanMessage({ content: [image], additional_kwargs: { qqbot_attachment_refs: [{ refId: 'att_picture', kind: 'image' }] } });
  includeAttachmentReferences(message);
  expect(message.content[0]).toEqual(image);
  expect(message.content[1]).toMatchObject({ type: 'text', text: expect.stringContaining('att_picture') });
});
