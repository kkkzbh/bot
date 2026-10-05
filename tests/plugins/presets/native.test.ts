vi.mock('koishi', async () => { const { createRequire } = await import('node:module'); return createRequire(process.cwd() + '/package.json')('koishi'); });
import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { loadRolePreset, loadContextPreset, compileContextPreset } from '../../../src/plugins/presets/compiler.js';
import { nativePreset } from '../../../src/plugins/presets/native.js';

describe('native preset publication', () => {
  it.each(['catgirl', 'empty', 'sakiko', 'sakiko-cold', 'sydney'])('maps bundled %s role and output limits', async id => {
    const role = loadRolePreset(await readFile(`data/chathub/role-presets/${id}.yml`, 'utf8'), { source: 'bundled' });
    const preset = loadContextPreset(await readFile(`data/chathub/context-presets/${id}.yml`, 'utf8'), role, { source: 'bundled' });
    const native = nativePreset(preset);
    expect(native.keywords).toContain(id);
    expect(native.prompts.map(m => m.content)).toEqual(role.messages.map(m => m.content));
    expect(native.config.maxOutputToken).toBe(preset.promptConfig.maxOutputToken);
    const history = preset.definition.blocks.find(b => b.type === 'chatHistory')!;
    if (history.type === 'chatHistory') history.maxTokens = 100;
    expect(() => compileContextPreset(preset.definition, role, { source: 'runtime', raw: '' })).toThrow('per-block token limits');
  });
});

it('activates waiting consumers after the asynchronous preset catalog is initialized', async () => {
  const { createRequire } = await import('node:module');
  const { mkdtemp, mkdir, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join, resolve } = await import('node:path');
  const require = createRequire(process.cwd() + '/package.json');
  require('koishi-plugin-chatluna');
  const { Context } = require('koishi');
  const { apply } = await import('../../../src/plugins/presets/index.js');
  const ctx = new Context();
  const directory = await mkdtemp(join(tmpdir(), 'preset-service-'));
  ctx.plugin(require('@koishijs/plugin-database-memory').default);
  let activated = false;
  ctx.plugin({ name: 'preset-consumer', inject: ['qqbotPresets'], apply() { activated = true; } });
  await ctx.start();
  try {
    require('koishi-plugin-chatluna/services/chat').ChatLunaService.prototype._defineDatabase.call({ ctx });
    await ctx.model.prepared();
    const published = join(directory, 'native');
    await mkdir(published);
    ctx.provide('chatluna');
    ctx.set('chatluna', { preset: { resolvePresetDir: () => published, loadAllPreset: async () => {} }, currentConfig: { defaultPreset: 'sakiko' } });
    ctx.plugin({ name: 'preset-catalog', inject: ['chatluna', 'database'], apply: async (scope: any) => apply(scope, {
      bundledContextPresetDir: resolve('data/chathub/context-presets'),
      bundledRolePresetDir: resolve('data/chathub/role-presets'),
      runtimeContextPresetDir: join(directory, 'contexts'), runtimeRolePresetDir: join(directory, 'roles'),
    }) });
    await vi.waitFor(() => expect(activated).toBe(true));
  } finally { await ctx.stop(); await rm(directory, { recursive: true, force: true }); }
});

it('deletes an unreferenced context preset when conversations lack a binding key', async () => {
  const { createRequire } = await import('node:module');
  const { mkdtemp, mkdir, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join, resolve } = await import('node:path');
  const require = createRequire(process.cwd() + '/package.json');
  require('koishi-plugin-chatluna');
  const { Context } = require('koishi');
  const { apply } = await import('../../../src/plugins/presets/index.js');
  const ctx = new Context();
  const directory = await mkdtemp(join(tmpdir(), 'preset-delete-'));
  ctx.plugin(require('@koishijs/plugin-database-memory').default);
  let presets: any;
  ctx.plugin({ name: 'preset-consumer', inject: ['qqbotPresets'], apply(scope: any) { presets = scope.qqbotPresets; } });
  await ctx.start();
  try {
    require('koishi-plugin-chatluna/services/chat').ChatLunaService.prototype._defineDatabase.call({ ctx });
    await ctx.model.prepared();
    const published = join(directory, 'native');
    await mkdir(published);
    ctx.provide('chatluna');
    ctx.set('chatluna', { preset: { resolvePresetDir: () => published, loadAllPreset: async () => {} }, currentConfig: { defaultPreset: 'sakiko' } });
    ctx.plugin({ name: 'preset-catalog', inject: ['chatluna', 'database'], apply: async (scope: any) => apply(scope, {
      bundledContextPresetDir: resolve('data/chathub/context-presets'),
      bundledRolePresetDir: resolve('data/chathub/role-presets'),
      runtimeContextPresetDir: join(directory, 'contexts'), runtimeRolePresetDir: join(directory, 'roles'),
    }) });
    await vi.waitFor(() => expect(presets).toBeDefined());
    await ctx.database.create('chatluna_conversation', { id: 'legacy', bindingKey: null, preset: 'sakiko' });
    const sakiko = presets.getContextPreset('sakiko').value;
    const created = await presets.createContextPreset({ ...sakiko.definition, id: 'scratch', displayName: 'Scratch', aliases: [] });
    await presets.deleteContextPreset('scratch', created.revision);
    expect(presets.listContextPresets().value.some((preset: { id: string }) => preset.id === 'scratch')).toBe(false);
  } finally { await ctx.stop(); await rm(directory, { recursive: true, force: true }); }
});
