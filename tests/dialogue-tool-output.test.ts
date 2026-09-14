import { it, expect, vi } from 'vitest';
import { ToolMessage } from '@langchain/core/messages';
import { toolObservationContent } from '../src/plugins/reply/dialogue/tool-output.js';

it('keeps image content visible while excerpting large tool text', async () => {
  const image = { type: 'image_url', image_url: { url: `data:image/png;base64,${'a'.repeat(20000)}` } };
  const archive = vi.fn(async () => 'artifact-ref');
  const output = await toolObservationContent(new ToolMessage({ tool_call_id: 'call', content: [
    { type: 'text', text: 'x'.repeat(20000) }, image,
  ] }), archive);
  expect(output[1]).toEqual(image);
  expect(output[0]).toMatchObject({ type: 'text', text: expect.stringContaining('artifact-ref') });
  expect(archive).toHaveBeenCalledTimes(1);
});
it('keeps ordinary structured data as tool text', async () => {
  expect(await toolObservationContent({ result: [1, 2] }, async () => '')).toBe('{"result":[1,2]}');
});
