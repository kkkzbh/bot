import './codex-oauth-bridge-fixture.js';
import {
  readFileSync
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  CODEX_RELEASE_METADATA_TTL_MS,
  CODEX_RELEASE_METADATA_URL,
  CodexReleaseMetadataProvider,
} from '../src/plugins/codex-oauth/release-metadata.js';
import { createTempDir } from './codex-oauth-bridge-fixture.js';

describe('Codex release metadata', () => {

  it('synchronizes official release metadata with ETag revalidation and atomic state', async () => {
    const dir = createTempDir();
    let now = Date.parse('2026-07-25T00:00:00.000Z');
    const fetchFn = vi.fn()
      .mockImplementationOnce(async (_url: string, init?: RequestInit) => {
        expect(new Headers(init?.headers).get('if-none-match')).toBeNull();
        return new Response(JSON.stringify({
          tag_name: 'rust-v0.145.0',
          draft: false,
          prerelease: false,
        }), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            ETag: '"release-v145"',
          },
        });
      })
      .mockImplementationOnce(async (_url: string, init?: RequestInit) => {
        expect(new Headers(init?.headers).get('if-none-match')).toBe('"release-v145"');
        return new Response(null, { status: 304 });
      });
    const provider = new CodexReleaseMetadataProvider({
      stateDir: join(dir, '.runtime'),
      fetchFn: fetchFn as typeof fetch,
      now: () => now,
    });

    await expect(provider.refresh({ force: true })).resolves.toMatchObject({
      status: 'ready',
      clientVersion: '0.145.0',
      fetchedAt: '2026-07-25T00:00:00.000Z',
    });
    expect(JSON.parse(readFileSync(join(dir, '.runtime/codex-release-metadata.json'), 'utf8'))).toEqual({
      schemaVersion: 1,
      version: '0.145.0',
      releaseTag: 'rust-v0.145.0',
      etag: '"release-v145"',
      fetchedAt: '2026-07-25T00:00:00.000Z',
    });

    now += CODEX_RELEASE_METADATA_TTL_MS;
    await expect(provider.refresh()).resolves.toMatchObject({
      status: 'ready',
      clientVersion: '0.145.0',
      fetchedAt: '2026-07-25T01:00:00.000Z',
    });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(fetchFn.mock.calls.every(([url]) => url === CODEX_RELEASE_METADATA_URL)).toBe(true);
  });


  it('marks release metadata degraded after a failed refresh and keeps the last confirmed version', async () => {
    const dir = createTempDir();
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        tag_name: 'rust-v0.145.0',
        draft: false,
        prerelease: false,
      }), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          ETag: '"release-v145"',
        },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'rate limit exceeded' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      }));
    const provider = new CodexReleaseMetadataProvider({
      stateDir: join(dir, '.runtime'),
      fetchFn: fetchFn as typeof fetch,
    });

    await provider.refresh({ force: true });
    await expect(provider.refresh({ force: true })).resolves.toMatchObject({
      status: 'degraded',
      clientVersion: '0.145.0',
      error: expect.stringContaining('HTTP 403 / rate limit exceeded'),
    });
    expect(JSON.parse(readFileSync(join(dir, '.runtime/codex-release-metadata.json'), 'utf8'))).toMatchObject({
      version: '0.145.0',
      releaseTag: 'rust-v0.145.0',
    });
  });


  it('rejects draft, prerelease, and malformed release tags without manufacturing a client version', async () => {
    const fixtures = [
      {
        payload: { tag_name: 'rust-v9.9.9', draft: true, prerelease: false },
        error: 'draft',
      },
      {
        payload: { tag_name: 'rust-v9.9.9', draft: false, prerelease: true },
        error: 'prerelease',
      },
      {
        payload: { tag_name: 'v9.9.9', draft: false, prerelease: false },
        error: 'release tag',
      },
    ];

    for (const fixture of fixtures) {
      const dir = createTempDir();
      const provider = new CodexReleaseMetadataProvider({
        stateDir: join(dir, '.runtime'),
        fetchFn: vi.fn(async () => new Response(JSON.stringify(fixture.payload), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            ETag: '"unconfirmed"',
          },
        })) as typeof fetch,
      });

      await expect(provider.refresh({ force: true })).resolves.toMatchObject({
        status: 'unavailable',
        clientVersion: null,
        error: expect.stringContaining(fixture.error),
      });
    }
  });
});
