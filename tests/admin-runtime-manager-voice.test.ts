import './admin-runtime-manager-fixture.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  AdminRuntimeManager
} from '../src/plugins/admin-api/server.js';
import { createMinimalWav, createSystemdShowExec, createTempDir } from './admin-runtime-manager-fixture.js';

describe('admin manager / voice', () => {
  it('probes TTS health and synthesizes a WAV sample through the configured gateway', async () => {
    const dir = createTempDir();
    const envFilePath = join(dir, '.env.local');
    writeFileSync(
      envFilePath,
      [
        'QQ_VOICE_TTS_BASE_URL=http://127.0.0.1:5162',
        'QQ_VOICE_TTS_API_KEY=secret',
        '',
      ].join('\n'),
      'utf8',
    );

    const wav = createMinimalWav();
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      expect(init?.headers).toMatchObject({ Authorization: 'Bearer secret' });
      if (url === 'http://127.0.0.1:5162/healthz') {
        return new Response(JSON.stringify({
          status: 'ok',
          running: true,
          upstreamHost: '127.0.0.1',
          upstreamPort: 9880,
          device: 'cuda',
          isHalf: true,
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url === 'http://127.0.0.1:5162/synthesize') {
        expect(JSON.parse(String(init?.body))).toMatchObject({
          text: '你好',
          speaker: 'sakiko',
          style: 'black',
          format: 'wav',
        });
        const body = new ArrayBuffer(wav.byteLength);
        new Uint8Array(body).set(wav);
        return new Response(body, { status: 200, headers: { 'content-type': 'audio/wav' } });
      }
      return new Response('not found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const manager = new AdminRuntimeManager({
      rootDir: dir,
      envFilePath,
      execFile: createSystemdShowExec('active'),
    });

    await expect(manager.probeTtsHealth()).resolves.toMatchObject({
      status: 'ok',
      running: true,
      upstreamHost: '127.0.0.1',
      upstreamPort: 9880,
      device: 'cuda',
      isHalf: true,
    });

    await expect(manager.synthesizeTtsAudio({ text: '你好', style: 'black' })).resolves.toMatchObject({
      data: expect.any(Uint8Array),
      contentType: 'audio/wav',
      sampleRate: 32000,
      channels: 1,
    });
  });
});
