import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import YAML from 'yaml';

const require = createRequire(import.meta.url);
const { Context, Schema } = require('koishi');
const { default: NodeLoader } = createRequire(require.resolve('koishi'))('@koishijs/loader');
const { ConfigWriter } = require('@koishijs/plugin-config');

describe('native configuration reload', () => {
  it('resolves leaf settings on repeated plugin and group updates while persisting expressions', async () => {
    mkdirSync(resolve('.runtime/tmp'), { recursive: true });
    const directory = mkdtempSync(resolve('.runtime/tmp/config-reload-'));
    const observed: Array<{ endpoint: string; token: string; limit: number; language: string }> = [];
    const plugin = {
      name: 'reload-test',
      Config: Schema.object({ endpoint: Schema.string(), token: Schema.string(), limit: Schema.any(), language: Schema.string() }),
      apply(_ctx: typeof Context, config: typeof observed[number]) { observed.push({ ...config }); },
    };
    const raw = {
      endpoint: '${{ env.TEST_ENDPOINT }}', token: '${{ env.TEST_TOKEN }}',
      limit: '${{ +env.TEST_LIMIT }}', language: 'ja', $label: '语音',
    };
    const loader = new NodeLoader();
    loader.import = async () => plugin;
    loader.fullReload = () => {};
    loader.params = { env: { TEST_ENDPOINT: 'http://127.0.0.1:5162', TEST_TOKEN: 'test-only-secret', TEST_LIMIT: '80' } };
    loader.config = { plugins: { 'group:settings': { $label: '配置', 'reload-test:voice': raw } } };
    loader.filename = resolve(directory, 'koishi.yml');
    loader.mime = 'application/yaml';
    loader.writable = true;
    const app = await loader.createApp();
    const group = loader.entry.scope[NodeLoader.kRecord]['group:settings'];
    const writer = { loader, resolveFork: (id: string) => id === 'settings' ? group : loader.entry.scope };
    const update = (parent: string, key: string, config: unknown) => ConfigWriter.prototype.reload.call(writer, parent, key, config);
    try {
      await app.start();
      await app.lifecycle.flush();
      expect(observed).toEqual([{ endpoint: 'http://127.0.0.1:5162', token: 'test-only-secret', limit: 80, language: 'ja' }]);
      for (const language of ['zh', 'en', 'zh']) {
        await update('settings', 'reload-test:voice', { ...raw, language });
        await app.lifecycle.flush();
        expect(observed.at(-1)).toEqual({ endpoint: 'http://127.0.0.1:5162', token: 'test-only-secret', limit: 80, language });
      }
      await update('', 'group:settings', { $label: '配置', 'reload-test:voice': { ...raw, language: 'auto' } });
      await app.lifecycle.flush();
      expect(observed.at(-1)?.language).toBe('auto');
      expect(observed.at(-1)?.endpoint).toBe('http://127.0.0.1:5162');
      const saved = readFileSync(loader.filename, 'utf8');
      expect(YAML.parse(saved).plugins['group:settings']['reload-test:voice']).toEqual({ ...raw, language: 'auto' });
      expect(saved).not.toContain('test-only-secret');
      expect(saved).not.toContain('http://127.0.0.1:5162');
      expect(observed).toHaveLength(5);
    } finally {
      loader.unload(group.ctx, 'reload-test:voice');
      loader.unload(loader.entry, 'group:settings');
      loader.unload(app, 'group:entry');
      await loader.writeConfig();
      await app.stop();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
