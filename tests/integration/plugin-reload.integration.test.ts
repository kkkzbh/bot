import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
vi.mock('koishi', async () => (await import('node:module')).createRequire(import.meta.url)('koishi'));
vi.mock('koishi-plugin-chatluna/utils/string', async () => (await import('node:module')).createRequire(import.meta.url)('koishi-plugin-chatluna/utils/string'));
import * as reply from '../../src/plugins/reply/index.js';
import * as sticker from '../../src/plugins/sticker/index.js';
import * as modelGuard from '../../src/plugins/model-guard/index.js';
import * as attachment from '../../src/plugins/attachment/index.js';
import * as nativeFeature from '../../src/plugins/native-feature-chat/index.js';
import { createTestModelRuntime } from '../support/model-runtime-fixture.js';

const require = createRequire(import.meta.url);
const { Context } = require('koishi');
require('koishi-plugin-chatluna');
const { ChatChain } = require('koishi-plugin-chatluna/chains');

describe('ChatLuna extension lifecycle', () => {
  it.each([
    ['reply', reply.apply, 6, []],
    ['sticker', sticker.apply, 0, ['sticker']],
    ['model-guard', modelGuard.apply, 2, []],
    ['attachment', attachment.apply, 0, ['attachment-archive', 'attachment-context']],
    ['native-feature-chat', nativeFeature.apply, 0, ['native-features']],
  ] as const)('removes %s handlers on every unload before registering its replacement', async (name, apply, count, contributorNames) => {
    mkdirSync(resolve('.runtime/tmp'), { recursive: true });
    const directory = mkdtempSync(resolve('.runtime/tmp/plugin-reload-'));
    const app = new Context();
    const chain = new ChatChain(app, {});
    const tools = new Map<string, unknown>();
    const contributors = new Set<string>();
    const qqbotDialogue = {
      register(contributor: string) {
        expect(contributors.has(contributor)).toBe(false);
        contributors.add(contributor);
        return () => contributors.delete(contributor);
      },
    };
    const models = createTestModelRuntime();
    const chatluna = {
      chatChain: chain,
      contextManager: { pipeline: () => () => {}, inject: () => {} },
      platform: {
        registerTool(key: string, value: unknown) {
          expect(tools.has(key)).toBe(false);
          tools.set(key, value);
          return () => tools.delete(key);
        },
      },
      registerCallbacksProvider: () => () => {},
    };
    const services = {
      chatluna,
      database: { get: async () => [], set: async () => {}, upsert: async () => {}, remove: async () => {} },
      model: { extend: () => {} },
      featurePolicy: {}, naturalTriggerConfig: {}, toolPolicy: {}, promptFragmentPolicy: {},
      modelRuntime: models.modelRuntime, modelConfig: models.modelConfig,
      chatluna_storage: {}, qqbotAttachment: {}, qqbotDialogue,
    };
    for (const [key, value] of Object.entries(services)) {
      if (name === 'attachment' && key === 'qqbotAttachment') continue;
      if (name === 'reply' && key === 'qqbotDialogue') continue;
      app.provide(key, value, true);
    }
    const config = name === 'reply'
      ? reply.Config({ asrBaseUrl: '', asrApiKey: '', ttsBaseUrl: '', ttsApiKey: '', outputEnabled: false })
      : name === 'sticker' ? { stickerDir: directory }
        : name === 'attachment' ? attachment.Config({ voiceAsrBaseUrl: '', voiceAsrApiKey: '' }) : {};
    const plugin = { name: `reload-${name}`, apply: (ctx: never) => apply(ctx, config as never) };
    const handlerNames = () => [...chain._graph._tasks.keys()];
    let fork;
    try {
      await app.start();
      for (let iteration = 0; iteration < 3; iteration += 1) {
        fork = app.plugin(plugin, {});
        await app.lifecycle.flush();
        expect(handlerNames()).toHaveLength(count);
        expect(new Set(handlerNames()).size).toBe(count);
        expect([...contributors]).toEqual(contributorNames);
        fork.dispose();
        await app.lifecycle.flush();
        expect(handlerNames()).toEqual([]);
        expect(tools.size).toBe(0);
        expect(contributors.size).toBe(0);
        fork = undefined;
      }
    } finally {
      fork?.dispose();
      await app.stop();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
