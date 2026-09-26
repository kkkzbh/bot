import './admin-runtime-manager-fixture.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  AdminRuntimeManager
} from '../src/plugins/admin-api/server.js';
import { createSystemdShowExec, createTempDir } from './admin-runtime-manager-fixture.js';

describe('admin manager / settings', () => {
  it('rejects unsupported env keys when saving env', async () => {
    const dir = createTempDir();
    const envFilePath = join(dir, '.env.local');
    writeFileSync(envFilePath, 'UNMANAGED_FLAG=keep\n', 'utf8');

    const manager = new AdminRuntimeManager({ rootDir: dir, envFilePath });
    await expect(manager.saveEnv({ HACKED: '1' } as any)).rejects.toThrow('不支持这个配置项');
  });

  it.each(['QQ_VOICE_OUTPUT_MAX_WORDS', 'QQ_VOICE_INPUT_ENABLED', 'QQBOT_REPLY_INTERRUPT_ENABLED', 'GENSHIN_ALLOWED_GROUPS'])('rejects plugin setting %s on the environment endpoint without writing', async (key) => {
    const dir = createTempDir();
    const envFilePath = join(dir, '.env.local');
    writeFileSync(envFilePath, 'UNMANAGED_FLAG=keep\n', 'utf8');
    const manager = new AdminRuntimeManager({ rootDir: dir, envFilePath });
    await expect(manager.saveEnv({ [key]: '96' })).rejects.toThrow('不支持这个配置项');
    expect(readFileSync(envFilePath, 'utf8')).toBe('UNMANAGED_FLAG=keep\n');
  });

  it('reads state from .env.server when that is the active runtime env file', async () => {
    const dir = createTempDir();
    writeFileSync(join(dir, '.env.server'), 'CHAOXING_ANSWER_PROVIDER_API_KEY=old-token\n', 'utf8');
    vi.stubEnv('QQBOT_ENV_FILE', '.env.server');

    const manager = new AdminRuntimeManager({ rootDir: dir });
    await expect(manager.getManagedEnv()).resolves.toMatchObject({
      CHAOXING_ANSWER_PROVIDER_API_KEY: 'old-token',
    });
    expect(manager.getEnvFilesState()).toMatchObject({
      mode: 'single',
      editTarget: join(dir, '.env.server'),
    });
  });

  it('writes layered env updates into the runtime override file only', async () => {
    const dir = createTempDir();
    const baseEnvFilePath = join(dir, '.env.server');
    const overrideEnvFilePath = join(dir, '.env.runtime');
    writeFileSync(baseEnvFilePath, 'CHAOXING_ANSWER_PROVIDER_API_KEY=old-token\n', 'utf8');

    const manager = new AdminRuntimeManager({
      rootDir: dir,
      envBaseFilePath: baseEnvFilePath,
      envOverrideFilePath: overrideEnvFilePath,
    });

    await expect(manager.saveEnv({ CHAOXING_ANSWER_PROVIDER_API_KEY: 'new-token' })).resolves.toMatchObject({
      CHAOXING_ANSWER_PROVIDER_API_KEY: 'new-token',
    });
    expect(readFileSync(baseEnvFilePath, 'utf8')).toContain('CHAOXING_ANSWER_PROVIDER_API_KEY=old-token');
    expect(readFileSync(overrideEnvFilePath, 'utf8')).toContain('CHAOXING_ANSWER_PROVIDER_API_KEY=new-token');
  });

  it('writes local default env updates into .runtime/.env.runtime instead of .env.local', async () => {
    const dir = createTempDir();
    const baseEnvFilePath = join(dir, '.env.local');
    const overrideEnvFilePath = join(dir, '.runtime/.env.runtime');
    writeFileSync(baseEnvFilePath, 'CHAOXING_ANSWER_PROVIDER_API_KEY=old-token\n', 'utf8');

    const manager = new AdminRuntimeManager({ rootDir: dir });

    await expect(manager.saveEnv({ CHAOXING_ANSWER_PROVIDER_API_KEY: 'new-token' })).resolves.toMatchObject({
      CHAOXING_ANSWER_PROVIDER_API_KEY: 'new-token',
    });
    expect(readFileSync(baseEnvFilePath, 'utf8')).toContain('CHAOXING_ANSWER_PROVIDER_API_KEY=old-token');
    expect(readFileSync(overrideEnvFilePath, 'utf8')).toContain('CHAOXING_ANSWER_PROVIDER_API_KEY=new-token');
  });

  it('loads TTS state from bot env and the local GPT-SoVITS env file', async () => {
    const dir = createTempDir();
    const envFilePath = join(dir, '.env.local');
    const ttsEnvFilePath = join(dir, 'config/voice-tts.local.env');
    mkdirSync(join(dir, 'config'), { recursive: true });
    writeFileSync(
      envFilePath,
      [
        'QQ_VOICE_TTS_BASE_URL=http://127.0.0.1:5162',
        'QQ_VOICE_TTS_API_KEY=secret',
        '',
      ].join('\n'),
      'utf8',
    );
    writeFileSync(
      ttsEnvFilePath,
      [
        'VOICE_TTS_HOST=127.0.0.1',
        'VOICE_TTS_PORT=5162',
        'VOICE_TTS_INTERNAL_HOST=127.0.0.1',
        'VOICE_TTS_INTERNAL_PORT=9880',
        'VOICE_TTS_DEVICE=cuda',
        'VOICE_TTS_IS_HALF=true',
        'VOICE_TTS_TEXT_LANG=all_zh',
        'VOICE_TTS_PROMPT_LANG=all_ja',
        'VOICE_TTS_VERSION=v2ProPlus',
        '',
      ].join('\n'),
      'utf8',
    );

    const manager = new AdminRuntimeManager({
      rootDir: dir,
      envFilePath,
      ttsEnvFilePath,
      execFile: createSystemdShowExec('active'),
    });

    await expect(manager.getManagedEnv()).resolves.toMatchObject({
      QQ_VOICE_TTS_BASE_URL: 'http://127.0.0.1:5162',
      QQ_VOICE_TTS_API_KEY: 'secret',
    });
    await expect(manager.getTtsState()).resolves.toMatchObject({
      localGateway: expect.objectContaining({
        provider: 'gpt-sovits',
        manageable: true,
        envFile: ttsEnvFilePath,
        envFileExists: true,
        resolved: expect.objectContaining({
          baseUrl: 'http://127.0.0.1:5162',
          upstreamBaseUrl: 'http://127.0.0.1:9880',
          device: 'cuda',
          isHalf: true,
          textLang: 'all_zh',
          promptLang: 'all_ja',
          version: 'v2ProPlus',
        }),
      }),
      health: expect.objectContaining({
        status: 'unknown',
        targetBaseUrl: 'http://127.0.0.1:5162',
      }),
    });
  });

  it('saves TTS bot env separately from local gateway env', async () => {
    const dir = createTempDir();
    const envFilePath = join(dir, '.env.local');
    const ttsEnvFilePath = join(dir, 'config/voice-tts.local.env');
    mkdirSync(join(dir, 'config'), { recursive: true });
    writeFileSync(envFilePath, 'QQ_VOICE_TTS_BASE_URL=http://127.0.0.1:5162\n', 'utf8');
    writeFileSync(ttsEnvFilePath, 'VOICE_TTS_TEXT_LANG=all_zh\n', 'utf8');

    const manager = new AdminRuntimeManager({
      rootDir: dir,
      envFilePath,
      ttsEnvFilePath,
      execFile: createSystemdShowExec('active'),
    });
    const result = await manager.saveTtsSettings({
      botEnv: {
        QQ_VOICE_TTS_API_KEY: 'new-tts-token',
      },
      localEnv: {
        VOICE_TTS_TEXT_LANG: 'auto',
      },
    });

    expect(result.restartRequired).toEqual({ bot: true, tts: true });
    expect(result.env.QQ_VOICE_TTS_API_KEY).toBe('new-tts-token');
    expect(readFileSync(envFilePath, 'utf8')).toContain('QQ_VOICE_TTS_API_KEY=new-tts-token');
    expect(readFileSync(ttsEnvFilePath, 'utf8')).toContain('VOICE_TTS_TEXT_LANG=auto');
    expect(readFileSync(ttsEnvFilePath, 'utf8')).not.toContain('QQ_VOICE_TTS_API_KEY');
  });

  it('rejects local TTS env writes from a server runtime manager', async () => {
    const dir = createTempDir();
    const envFilePath = join(dir, '.env.server');
    writeFileSync(envFilePath, 'QQ_VOICE_TTS_BASE_URL=http://100.64.0.1:5162\n', 'utf8');

    const manager = new AdminRuntimeManager({
      rootDir: dir,
      envFilePath,
      ttsEnvFilePath: join(dir, 'config/voice-tts.local.env'),
      execFile: createSystemdShowExec('active'),
    });

    await expect(
      manager.saveTtsSettings({
        localEnv: {
          VOICE_TTS_TEXT_LANG: 'auto',
        },
      }),
    ).rejects.toThrow('当前运行角色不管理本机 TTS 网关配置');
  });
});
