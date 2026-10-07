import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import YAML from 'yaml';
import { migrateNaturalTriggerPlugin } from './migrate-natural-trigger-plugin.mjs';
import { addNtePlugin } from './add-nte-plugin.mjs';

// After adoption, runtime YAML is operator-owned and survives deployments.
// Structural configuration upgrades are explicit migrations. Once production has applied one, the
// next release deletes it; a config that still carries a retired layout must first be deployed with
// the last release that migrates it.
const LAST_RELEASE_WITH_RETIRED_MIGRATIONS = '3ac9466';

const bare = key => String(key).replace(/^~/, '');
const isGroup = key => bare(key).startsWith('group:');

function pluginEntries(group) {
  return Object.entries(group ?? {}).flatMap(([key, value]) =>
    isGroup(key) ? pluginEntries(value) : [[bare(key), value, key]]);
}

function retiredLayout(config) {
  if (config?.plugins?.['group:entry']) return 'the group:entry plugin group';
  const entries = pluginEntries(config?.plugins);
  if (entries.some(([key]) => key.startsWith('./dist/plugins/'))) return 'path-based local plugin keys';
  if (entries.some(([key, value]) => key.startsWith('@qqbot/natural-trigger-config:') && value?.configPath)) {
    return 'a natural trigger configPath';
  }
  return null;
}

export function prepareConsoleConfig(previous, template) {
  if (!previous) return template;
  const config = YAML.parse(previous);
  const keys = pluginEntries(config?.plugins).map(([key]) => key);
  // A config without the native Console predates operator ownership; the template replaces it.
  if (!keys.some(key => key === 'config:native-config' || key.endsWith(':management-console'))) return template;
  const retired = retiredLayout(config);
  if (retired) {
    throw new Error(`The Koishi config still uses ${retired}, whose migration was retired; deploy release ${LAST_RELEASE_WITH_RETIRED_MIGRATIONS} first.`);
  }
  const enabled = pluginEntries(config?.plugins).map(([, , key]) => key);
  if (!keys.includes('config:native-config') || !enabled.includes('@qqbot/management-console:management-console')) {
    throw new Error('Native management configuration is incomplete; restore the management-console plugin before deploying.');
  }
  return addNtePlugin(migrateNaturalTriggerPlugin(previous), template);
}

if (process.argv[1]?.endsWith('/prepare-console-config.mjs')) {
  const [previousPath, nextPath] = process.argv.slice(2);
  if (!previousPath || !nextPath) throw new Error('Expected previous and next configuration paths.');
  const next = prepareConsoleConfig(existsSync(previousPath) ? readFileSync(previousPath, 'utf8') : null, readFileSync(nextPath, 'utf8'));
  writeFileSync(nextPath, next, { mode: 0o600 });
}
