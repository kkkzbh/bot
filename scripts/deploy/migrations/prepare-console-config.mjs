import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import YAML from 'yaml';
import { parseEnv } from 'node:util';
import { dirname, resolve } from 'node:path';
import { migratePluginSettings } from './migrate-plugin-settings.mjs';
import { migrateNaturalTriggerSettings } from './migrate-natural-trigger-settings.mjs';
import { migrateNaturalTriggerPlugin } from './migrate-natural-trigger-plugin.mjs';
import { migrateFeatureCommands } from './migrate-feature-commands.mjs';
import { migrateConsoleLayout } from './migrate-console-layout.mjs';
import { adoptConsolePlugins } from './migrate-console-plugins.mjs';

// After adoption, runtime YAML is operator-owned and survives deployments.
// Structural configuration upgrades must be explicit migrations.
export function prepareConsoleConfig(previous, template, env = {}, baseDir = process.cwd()) {
  if (!previous) return template;
  const config = YAML.parse(previous);
  // Explicit migration: "entry" is reserved by Koishi's root loader scope.
  if (config?.plugins?.['group:entry']) {
    if (config.plugins['group:qqbot']) throw new Error('Conflicting QQBot plugin groups.');
    config.plugins['group:qqbot'] = config.plugins['group:entry'];
    delete config.plugins['group:entry'];
    previous = YAML.stringify(config);
  }
  function pluginKeys(group) {
    return Object.entries(group ?? {}).flatMap(([key, value]) =>
      /^~?group:/.test(key) ? [key, ...pluginKeys(value)] : [key]);
  }
  const originalKeys = pluginKeys(config?.plugins).map(key => key.replace(/^~/, ''));
  if (!originalKeys.some(key => key === 'config:native-config' || key.endsWith(':management-console'))) return template;
  let migrated = false;
  function migratePlugins(group) {
    const next = {};
    for (const [key, value] of Object.entries(group)) {
      const renamed = key.replace(/^(~?)\.\/dist\/plugins\/([^:]+):/, (_, disabled, path) => `${disabled}@qqbot/${path.replaceAll('/', '-')}:`);
      if (renamed !== key) migrated = true;
      if (/^~?group:/.test(key)) next[renamed] = migratePlugins(value);
      else next[renamed] = value;
    }
    return next;
  }
  config.plugins = migratePlugins(config.plugins);
  const keys = pluginKeys(config.plugins);
  if (!keys.some(key => key.replace(/^~/, '') === 'config:native-config')
    || !keys.includes('@qqbot/management-console:management-console')) {
    throw new Error('Native management configuration is incomplete; restore the management-console plugin before deploying.');
  }
  const settings = migrateNaturalTriggerPlugin(migrateNaturalTriggerSettings(migratePluginSettings(migrated ? YAML.stringify(config) : previous, env), env, baseDir));
  return migrateConsoleLayout(adoptConsolePlugins(migrateFeatureCommands(settings), template), template);
}
if (process.argv[1]?.endsWith('/prepare-console-config.mjs')) {
  const [previousPath, nextPath, ...envPaths] = process.argv.slice(2);
  if (!previousPath || !nextPath) throw new Error('Expected previous and next configuration paths.');
  const env = { ...process.env };
  for (const [index, path] of envPaths.entries()) {
    if (index > 0 && !existsSync(path)) continue;
    for (const [key, value] of Object.entries(parseEnv(readFileSync(path, 'utf8')))) {
      if (index > 0 && !value && env[key]) continue;
      env[key] = value;
    }
  }
  const next = prepareConsoleConfig(existsSync(previousPath) ? readFileSync(previousPath, 'utf8') : null, readFileSync(nextPath, 'utf8'), env, dirname(resolve(previousPath)));
  writeFileSync(nextPath, next, { mode: 0o600 });
}
