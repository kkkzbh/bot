import { it, expect, vi } from 'vitest';
import { ToolMessage } from '@langchain/core/messages';
import { toolObservationContent } from '../src/plugins/reply/dialogue/tool-output.js';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { resolveChatlunaSiblingPackageRoot } from './helpers/chatluna-paths.js';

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

it('accepts real tool messages from the linked runtime dependency', async () => {
  const linked = createRequire(join(resolveChatlunaSiblingPackageRoot('extension-agent'), 'package.json'));
  const ForeignToolMessage = linked('@langchain/core/messages').ToolMessage as typeof ToolMessage;
  const image = { type: 'image_url', image_url: { url: `data:image/png;base64,${'a'.repeat(20000)}` } };
  const result = new ForeignToolMessage({ tool_call_id: 'visual', content: [
    { type: 'text', text: '图片观察结果：红色正方形' }, image,
  ] });
  expect(result).not.toBeInstanceOf(ToolMessage);
  const archive = vi.fn(async () => 'artifact');
  expect(await toolObservationContent(result, archive)).toEqual(result.content);
  expect(archive).not.toHaveBeenCalled();
  const failure = new ForeignToolMessage({ tool_call_id: 'missing', content: 'File read failed: missing', status: 'error' });
  expect(await toolObservationContent(failure, archive)).toBe('File read failed: missing');
});
