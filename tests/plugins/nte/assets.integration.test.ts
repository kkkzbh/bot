import { expect, it, vi } from 'vitest';
import { NteAssetCache, nteAssetUrl } from '../../../src/plugins/nte/assets.js';
import { createTemporaryDirectory } from '../../support/temporary-directory.js';

const url = nteAssetUrl('avatar', '1003')!;
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aE6kAAAAASUVORK5CYII=', 'base64');

it('coalesces official image downloads and reuses the validated disk cache after restart', async () => {
  const cacheDir = createTemporaryDirectory('nte-assets-');
  const fetchImpl = vi.fn(async () => new Response(png, { headers: { 'content-type': 'image/png' } }));
  const cache = new NteAssetCache({ cacheDir, fetchImpl });
  const [first, second] = await Promise.all([cache.load(url), cache.load(url)]);
  expect(first).toMatchObject({ ok: true, mime: 'image/png', bytes: png.length });
  expect(second).toEqual(first);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(await new NteAssetCache({ cacheDir, fetchImpl }).load(url)).toEqual(first);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});

it('rejects untrusted hosts, cross-host redirects, oversized bodies and HTML masquerading as images', async () => {
  const cacheDir = createTemporaryDirectory('nte-assets-policy-');
  const fetchImpl = vi.fn(async () => new Response('', { status: 302, headers: { location: 'http://127.0.0.1/private' } }));
  const cache = new NteAssetCache({ cacheDir, fetchImpl });
  expect(await cache.load('http://127.0.0.1/private')).toMatchObject({ ok: false, failure: { stage: 'url' } });
  expect(fetchImpl).not.toHaveBeenCalled();
  expect(await cache.load(url)).toMatchObject({ ok: false, failure: { stage: 'redirect' } });
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(await new NteAssetCache({ cacheDir, maxBytes: 20, fetchImpl: async () => new Response(png) }).load(url)).toMatchObject({ ok: false, failure: { stage: 'size' } });
  expect(await new NteAssetCache({ cacheDir, fetchImpl: async () => new Response('<html>oops</html>', { headers: { 'content-type': 'image/png' } }) }).load(url)).toMatchObject({ ok: false, failure: { stage: 'type' } });
});
