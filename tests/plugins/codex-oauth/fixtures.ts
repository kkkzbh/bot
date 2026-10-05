import {
  mkdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, vi } from 'vitest';
import {
  CodexOAuthBridgeService
} from '../../../src/plugins/codex-oauth/service.js';
import { createTemporaryDirectory } from '../../support/temporary-directory.js';


const originalFetch = globalThis.fetch;

const TEST_CODEX_VERSION = '0.145.0';

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  globalThis.fetch = originalFetch;
});

function createTempDir(): string {
  const dir = createTemporaryDirectory('qqbot-codex-oauth-');
  return dir;
}

function base64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function fakeJwt(payload: Record<string, unknown>): string {
  return `${base64url({ alg: 'none', typ: 'JWT' })}.${base64url(payload)}.sig`;
}

function createService(dir: string) {
  writeCodexReleaseMetadata(dir);
  return new CodexOAuthBridgeService({
    rootDir: dir,
    envFiles: {
      mode: 'single',
      baseFilePath: join(dir, '.env.local'),
      overrideFilePath: null,
      editTarget: join(dir, '.env.local'),
    },
  });
}

function writeCodexReleaseMetadata(
  dir: string,
  overrides: Partial<{
    version: string;
    releaseTag: string;
    etag: string;
    fetchedAt: string;
  }> = {},
): void {
  const version = overrides.version ?? TEST_CODEX_VERSION;
  const stateDir = join(dir, '.runtime');
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, 'codex-release-metadata.json'), `${JSON.stringify({
    schemaVersion: 1,
    version,
    releaseTag: overrides.releaseTag ?? `rust-v${version}`,
    etag: overrides.etag ?? '"release-etag"',
    fetchedAt: overrides.fetchedAt ?? new Date().toISOString(),
  }, null, 2)}\n`, 'utf8');
}

function writeCodexAuth(dir: string, auth: unknown): void {
  const stateDir = join(dir, '.runtime');
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, 'codex-chatgpt.oauth.json'), `${JSON.stringify(auth, null, 2)}\n`, 'utf8');
}

function readCodexAuth(dir: string): any {
  return JSON.parse(readFileSync(join(dir, '.runtime/codex-chatgpt.oauth.json'), 'utf8'));
}

export { createService, createTempDir, fakeJwt, readCodexAuth, TEST_CODEX_VERSION, writeCodexAuth };
