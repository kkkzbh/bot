import './admin-runtime-manager-fixture.js';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  applyEnvPatchToContent,
  mergeManagedEnvRecords,
  readManagedEnvPatchFromContent,
  resolveBackupDirectory,
  resolveBotEnvFilePath,
  resolveBotEnvFiles,
  writeFileAtomicWithBackup
} from '../src/plugins/admin-api/server.js';
import { createTempDir } from './admin-runtime-manager-fixture.js';

describe('resolveBackupDirectory', () => {
  it('keeps generated backups under the owner backup directory', () => {
    const rootDir = createTempDir();

    expect(resolveBackupDirectory(rootDir, join(rootDir, 'data/koishi.db'))).toBe(join(rootDir, 'data/backup'));
    expect(resolveBackupDirectory(rootDir, join(rootDir, 'config/voice-tts.local.env'))).toBe(join(rootDir, 'config/backup'));
    expect(resolveBackupDirectory(rootDir, join(rootDir, '.runtime/.env.runtime'))).toBe(join(rootDir, '.runtime/backup'));
    expect(resolveBackupDirectory(rootDir, join(rootDir, '.env.local'))).toBe(join(rootDir, 'backup'));
  });
});

describe('admin env helpers', () => {
  it('keeps atomically written environment files private', async () => {
    const dir = createTempDir();
    const filePath = join(dir, '.env.runtime');
    writeFileSync(filePath, 'QQBOT_ANTI_RECALL_ENABLED=false\n', { mode: 0o640 });

    await writeFileAtomicWithBackup(filePath, 'QQBOT_ANTI_RECALL_ENABLED=true\n', {
      backupDir: join(dir, 'backup'),
    });

    expect(statSync(filePath).mode & 0o777).toBe(0o600);
  });

  it('preserves comments and unknown lines while patching managed keys', () => {
    const content = [
      '# comment',
      'UNMANAGED_PROVIDER_FLAG=keep',
      'UNMANAGED_FLAG=keep-me',
      'QQ_VOICE_TTS_API_KEY=old-token',
      '',
    ].join('\n');

    const next = applyEnvPatchToContent(content, {
      QQ_VOICE_TTS_API_KEY: 'new-token',
    });

    expect(next).toContain('# comment');
    expect(next).toContain('UNMANAGED_FLAG=keep-me');
    expect(next).toContain('UNMANAGED_PROVIDER_FLAG=keep');
    expect(next).toContain('QQ_VOICE_TTS_API_KEY=new-token');
  });

  it('keeps the original file when atomic write fails', async () => {
    const dir = createTempDir();
    const filePath = join(dir, '.env.local');
    writeFileSync(filePath, 'UNMANAGED_FLAG=keep\n', 'utf8');

    await expect(
      writeFileAtomicWithBackup(filePath, 'UNMANAGED_FLAG=next\n', {
        backupDir: join(dir, 'backup'),
        fs: {
          access: async () => undefined,
          chmod: async () => undefined,
          copyFile: async (...args) => writeFile(args[1] as string, readFileSync(args[0] as string, 'utf8'), 'utf8'),
          mkdir: async () => undefined,
          readFile: (async (path: unknown, encoding: unknown) =>
            readFileSync(String(path), encoding as BufferEncoding)) as any,
          readdir: async () => [],
          rename: async () => undefined,
          rm: async () => undefined,
          stat: async () => ({}) as any,
          writeFile: async () => {
            throw new Error('disk full');
          },
        },
      }),
    ).rejects.toThrow('disk full');

    expect(readFileSync(filePath, 'utf8')).toBe('UNMANAGED_FLAG=keep\n');
  });

  it('falls back to .env.server when .env.local is absent', () => {
    const dir = createTempDir();
    const envFilePath = join(dir, '.env.server');
    writeFileSync(envFilePath, 'UNMANAGED_FLAG=server\n', 'utf8');

    expect(resolveBotEnvFilePath(dir)).toBe(envFilePath);
  });

  it('prefers QQBOT_ENV_FILE when explicitly set', () => {
    const dir = createTempDir();
    writeFileSync(join(dir, '.env.local'), 'UNMANAGED_FLAG=local\n', 'utf8');
    writeFileSync(join(dir, '.env.server'), 'UNMANAGED_FLAG=server\n', 'utf8');
    vi.stubEnv('QQBOT_ENV_FILE', '.env.server');

    expect(resolveBotEnvFilePath(dir)).toBe(join(dir, '.env.server'));
  });

  it('switches to layered env mode when runtime override files are configured', () => {
    const dir = createTempDir();
    vi.stubEnv('QQBOT_ENV_BASE_FILE', '/opt/qqbot/current/.env.server');
    vi.stubEnv('QQBOT_ENV_OVERRIDE_FILE', '/opt/qqbot/shared/.env.runtime');

    expect(resolveBotEnvFiles(dir)).toEqual({
      mode: 'layered',
      baseFilePath: '/opt/qqbot/current/.env.server',
      overrideFilePath: '/opt/qqbot/shared/.env.runtime',
      editTarget: '/opt/qqbot/shared/.env.runtime',
    });
  });

  it('defaults local env files to layered mode with a runtime override file', () => {
    const dir = createTempDir();
    writeFileSync(join(dir, '.env.local'), 'UNMANAGED_FLAG=local\n', 'utf8');

    expect(resolveBotEnvFiles(dir)).toEqual({
      mode: 'layered',
      baseFilePath: join(dir, '.env.local'),
      overrideFilePath: join(dir, '.runtime/.env.runtime'),
      editTarget: join(dir, '.runtime/.env.runtime'),
    });
  });

  it('merges managed env values with runtime override precedence', () => {
    const merged = mergeManagedEnvRecords(
      readManagedEnvPatchFromContent([
        'CHAOXING_ANSWER_PROVIDER_API_KEY=old-token',
        'HBU_JW_CREDENTIAL_KEK_PATH=/opt/qqbot/data/hbu-jw/credential-kek.key',
      ].join('\n')),
      readManagedEnvPatchFromContent([
        'CHAOXING_ANSWER_PROVIDER_API_KEY=new-token',
        'GENSHIN_PUBLIC_BASE_URL=https://genshin.example.test',
        'HBU_JW_CREDENTIAL_KEK_PATH=',
      ].join('\n')),
    );

    expect(merged).toMatchObject({
      CHAOXING_ANSWER_PROVIDER_API_KEY: 'new-token',
      HBU_JW_CREDENTIAL_KEK_PATH: '/opt/qqbot/data/hbu-jw/credential-kek.key',
      GENSHIN_PUBLIC_BASE_URL: 'https://genshin.example.test',
    });
  });

});
