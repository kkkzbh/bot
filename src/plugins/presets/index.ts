import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { Context, Schema } from 'koishi';
import type { ChatLunaService } from '../../shared/chatluna/types.js';
import { nativePreset } from './native.js';
export { nativePreset } from './native.js';
import { PresetService } from './service.js';

export const name = 'qqbot-presets';
export const inject = ['chatluna', 'database'];
export const Config = Schema.object({
  bundledContextPresetDir: Schema.string().required(), runtimeContextPresetDir: Schema.string().required(),
  bundledRolePresetDir: Schema.string().required(), runtimeRolePresetDir: Schema.string().required(),
});
type Config = { bundledContextPresetDir: string; runtimeContextPresetDir: string; bundledRolePresetDir: string; runtimeRolePresetDir: string };

export async function apply(ctx: Context, config: Config) {
  const chatluna = ctx.get('chatluna') as ChatLunaService;
  const directory = chatluna.preset.resolvePresetDir();
  const service = new PresetService(ctx, config, async (presets, defaultId) => {
    const compiled = presets.map(preset => [preset, nativePreset(preset)] as const);
    await mkdir(directory, { recursive: true });
    for (const [preset, native] of compiled) {
      const file = join(directory, `qqbot-${preset.id}.yml`);
      await writeFile(`${file}.pending`, stringify(native));
      await rename(`${file}.pending`, file);
    }
    const names = new Set(presets.map(p => `qqbot-${p.id}.yml`));
    for (const file of await readdir(directory)) {
      if (file.startsWith('qqbot-') && file.endsWith('.yml') && !names.has(file)) await rm(join(directory, file));
    }
    await chatluna.preset.loadAllPreset();
    if (defaultId) chatluna.currentConfig.defaultPreset = defaultId;
  });
  await service.init(chatluna.currentConfig.defaultPreset);
  ctx.provide('qqbotPresets');
  ctx.set('qqbotPresets', service);
}

declare module 'koishi' { interface Context { qqbotPresets: PresetService } }

export * from '../../shared/presets/schema.js';
export * from '../../shared/presets/trace.js';
export { PresetService, PresetError } from './service.js';
