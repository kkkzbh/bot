import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const directories: string[] = [];
const validator = resolve('scripts/deploy/validation/validate-server-voice-env.mjs');
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function validate(overrides: Record<string, string>) {
  const directory = mkdtempSync(join(tmpdir(), 'qqbot-voice-env-'));
  directories.push(directory);
  const file = join(directory, 'voice.env');
  const values = {
    QQ_VOICE_TTS_BASE_URL: 'http://127.0.0.1:5162',
    QQ_VOICE_TTS_API_KEY: 'test-only-secret',
    ...overrides,
  };
  writeFileSync(file, Object.entries(values).map(([key, value]) => `${key}=${value}`).join('\n'));
  return spawnSync(process.execPath, [validator, file], { encoding: 'utf8' });
}

describe('server voice environment validation', () => {
  it.each(['127.0.0.1', 'localhost', '[::1]'])('accepts a server-local TTS endpoint at %s', (host) => {
    const result = validate({ QQ_VOICE_TTS_BASE_URL: `http://${host}:5162` });
    expect(result.status).toBe(0);
  });

  it.each([
    ['QQ_VOICE_TTS_BASE_URL', {}],
    ['QQ_VOICE_TTS_API_KEY', {}],
    ['QQ_VOICE_ASR_BASE_URL', { QQ_VOICE_ASR_API_KEY: 'test-only-secret' }],
    ['QQ_VOICE_ASR_API_KEY', { QQ_VOICE_ASR_BASE_URL: 'http://127.0.0.1:5161' }],
  ])('requires %s when the deployment endpoint is configured', (key, endpoint) => {
    const result = validate({ ...endpoint, [key]: '' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(key);
  });

  it('validates the configured endpoint without contacting it or printing credentials', () => {
    const result = validate({});
    expect(result.status).toBe(0);
    expect(result.stdout + result.stderr).not.toContain('test-only-secret');
  });

  it.each(['invalid', 'file:///etc/passwd', 'http://user:password@localhost:5162'])('rejects invalid service URL %s', (url) => {
    const result = validate({ QQ_VOICE_TTS_BASE_URL: url });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('QQ_VOICE_TTS_BASE_URL');
    expect(result.stderr).not.toContain('password');
  });

  it('allows a deployment without a TTS endpoint', () => {
    expect(validate({
      QQ_VOICE_TTS_BASE_URL: '', QQ_VOICE_TTS_API_KEY: '',
    }).status).toBe(0);
  });

  it('accepts the shipped server environment template', () => {
    const result = spawnSync(process.execPath, [validator, resolve('config/.env.server.example')], { encoding: 'utf8' });
    expect(result.status).toBe(0);
  });
});
