import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import YAML from 'yaml';

// After adoption, runtime YAML is operator-owned and survives deployments.
// Structural configuration upgrades are explicit migrations. Once production has applied one, the
// next release deletes it; a config that still carries a retired layout must first be deployed with
// the last release that migrates it. No migration is pending.
const MIGRATED_BY = {
  layoutRefactor: '3ac9466',
  naturalTriggerMerge: '2a2dd54',
};

const bare = key => String(key).replace(/^~/, '');
const isGroup = key => bare(key).startsWith('group:');

function pluginEntries(group) {
  return Object.entries(group ?? {}).flatMap(([key, value]) =>
    isGroup(key) ? pluginEntries(value) : [[bare(key), value, key]]);
}

function retiredLayout(config) {
  if (config?.plugins?.['group:entry']) return ['the group:entry plugin group', MIGRATED_BY.layoutRefactor];
  const entries = pluginEntries(config?.plugins);
  if (entries.some(([key]) => key.startsWith('./dist/plugins/'))) return ['path-based local plugin keys', MIGRATED_BY.layoutRefactor];
  const settings = entries.filter(([key]) => key.startsWith('@qqbot/natural-trigger-config:'));
  if (settings.some(([, value]) => value?.configPath)) return ['a natural trigger configPath', MIGRATED_BY.layoutRefactor];
  if (settings.length) return ['the separate natural trigger settings plugin', MIGRATED_BY.naturalTriggerMerge];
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
    const [layout, release] = retired;
    throw new Error(`The Koishi config still uses ${layout}, whose migration was retired; deploy release ${release} first.`);
  }
  const enabled = pluginEntries(config?.plugins).map(([, , key]) => key);
  if (!keys.includes('config:native-config') || !enabled.includes('@qqbot/management-console:management-console')) {
    throw new Error('Native management configuration is incomplete; restore the management-console plugin before deploying.');
  }
  return previous;
}

if (process.argv[1]?.endsWith('/prepare-console-config.mjs')) {
  const [previousPath, nextPath] = process.argv.slice(2);
  if (!previousPath || !nextPath) throw new Error('Expected previous and next configuration paths.');
  const next = prepareConsoleConfig(existsSync(previousPath) ? readFileSync(previousPath, 'utf8') : null, readFileSync(nextPath, 'utf8'));
  writeFileSync(nextPath, next, { mode: 0o600 });
}
