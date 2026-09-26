import './codex-oauth-bridge-fixture.js';
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  buildCodexBridgeBaseUrl,
  resolveCodexStateDir
} from '../src/plugins/codex-oauth/service.js';
import { writeFileAtomic } from '../src/plugins/codex-oauth/state-files.js';
import { createService, createTempDir } from './codex-oauth-bridge-fixture.js';

describe('codex oauth bridge helpers / state', () => {
  it('writes private state atomically and removes a failed staged file', async () => {
    const dir = createTempDir();
    const statePath = join(dir, 'state.json');

    await writeFileAtomic(statePath, '{"ok":true}\n');

    expect(readFileSync(statePath, 'utf8')).toBe('{"ok":true}\n');
    expect(statSync(statePath).mode & 0o777).toBe(0o600);

    const directoryTarget = join(dir, 'directory-target');
    mkdirSync(directoryTarget);
    await expect(writeFileAtomic(directoryTarget, 'uncommitted')).rejects.toThrow();
    expect(
      readdirSync(dir).filter((name) => name.startsWith('directory-target.tmp.')),
    ).toEqual([]);
  });

  it('resolves state dir from env mode and derives bridge url from koishi port', () => {
    expect(
      resolveCodexStateDir('/repo', {
        mode: 'single',
        baseFilePath: '/repo/.env.local',
        overrideFilePath: null,
        editTarget: '/repo/.env.local',
      }),
    ).toBe('/repo/.runtime');

    expect(
      resolveCodexStateDir('/repo', {
        mode: 'layered',
        baseFilePath: '/opt/qqbot/current/.env.server',
        overrideFilePath: '/opt/qqbot/shared/.env.runtime',
        editTarget: '/opt/qqbot/shared/.env.runtime',
      }),
    ).toBe('/opt/qqbot/shared/model-auth');

    vi.stubEnv('KOISHI_PORT', '6151');
    expect(buildCodexBridgeBaseUrl(process.env)).toBe('http://127.0.0.1:6151/api/internal/codex/v1');
  });

  it('generates and persists the bridge secret without reading legacy ChatLuna API keys', async () => {
    const dir = createTempDir();
    vi.stubEnv('CHATLUNA_CODEX_API_KEY', 'legacy-codex-secret');
    vi.stubEnv('CHATLUNA_API_KEY', 'legacy-generic-secret');

    const service = createService(dir);
    const config = await service.getRuntimeConfig();

    expect(config.baseUrl).toBe('http://127.0.0.1:5140/api/internal/codex/v1');
    expect(config.apiKey).not.toBe('legacy-codex-secret');
    expect(config.apiKey).not.toBe('legacy-generic-secret');
    expect(config.apiKey).toMatch(/^qqbot-codex-[a-f0-9]{48}$/);
    expect(readFileSync(join(dir, '.runtime/codex-oauth.bridge-secret'), 'utf8').trim()).toBe(config.apiKey);

    vi.stubEnv('CHATLUNA_CODEX_API_KEY', 'different-legacy-secret');
    expect((await createService(dir).getRuntimeConfig()).apiKey).toBe(config.apiKey);
  });
});
