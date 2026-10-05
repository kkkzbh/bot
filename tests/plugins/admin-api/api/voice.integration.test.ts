import './fixtures.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { voiceFeatureSettingKeys } from '../../../../src/admin/contracts/index.js';
import {
  AdminRuntimeManager
} from '../../../../src/plugins/admin-api/server.js';
import { createKoaCtx, createRuntime, createTempDir } from './fixtures.js';

describe('admin API plugin / voice', () => {
  it('redacts TTS secrets from both bot and local gateway state', async () => {
    const dir = createTempDir();
    mkdirSync(join(dir, 'config'), { recursive: true });
    writeFileSync(join(dir, 'config/voice-tts.local.env'), 'VOICE_TTS_API_KEY=local-tts-secret\n', 'utf8');
    const { server } = createRuntime(dir);

    const readTts = server.get.mock.calls.find((call) => call[0] === '/api/admin/v1/tts')?.[1];
    const ttsCtx = createKoaCtx();
    await readTts(ttsCtx);

    expect(ttsCtx.status).toBe(200);
    expect((ttsCtx.body as any).localGateway.secretState.VOICE_TTS_API_KEY).toEqual({ configured: true, value: null });
    expect((ttsCtx.body as any).botFields.map((field: any) => field.key))
      .toEqual([...voiceFeatureSettingKeys]);
    expect(JSON.stringify(ttsCtx.body)).not.toContain('tts-secret-value');
    expect(JSON.stringify(ttsCtx.body)).not.toContain('local-tts-secret');
  });

  it('updates TTS deployment credentials through the voice service endpoint', async () => {
    const dir = createTempDir();
    const { server } = createRuntime(dir);
    const patchTts = server.patch.mock.calls.find(
      (call) => call[0] === '/api/admin/v1/tts',
    )?.[1];
    const request = createKoaCtx({
      origin: 'https://admin.example.com',
      body: {
        botChanges: [
          { key: 'QQ_VOICE_TTS_BASE_URL', value: 'http://tts.example.test' },
          { key: 'QQ_VOICE_TTS_API_KEY', value: 'new-tts-key' },
        ],
        localChanges: [],
      },
    });

    await patchTts(request);

    expect(request.status).toBe(200);
    expect((request.body as any).tts.botFields).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'QQ_VOICE_TTS_BASE_URL', value: 'http://tts.example.test' }),
      expect.objectContaining({ key: 'QQ_VOICE_TTS_API_KEY', configured: true, value: null }),
    ]));
  });

  it('rejects model and cross-domain keys on the TTS mutation endpoint', async () => {
    const saveTtsSettings = vi.spyOn(AdminRuntimeManager.prototype, 'saveTtsSettings');
    const { server } = createRuntime(createTempDir());
    const patchTts = server.patch.mock.calls.find(
      (call) => call[0] === '/api/admin/v1/tts',
    )?.[1];
    const request = createKoaCtx({
      origin: 'https://admin.example.com',
      body: {
        botChanges: [{ key: 'QQBOT_MODEL_CONFIG_PATH', value: '/unexpected/model-config.json' }],
        localChanges: [],
      },
    });

    await patchTts(request);

    expect(request.status).toBe(400);
    expect(request.body).toMatchObject({
      error: {
        code: 'bad_request',
        message: '不支持这个配置项：QQBOT_MODEL_CONFIG_PATH',
      },
    });
    expect(saveTtsSettings).not.toHaveBeenCalled();
  });
});
