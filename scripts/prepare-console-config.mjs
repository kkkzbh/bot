import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import YAML from 'yaml';

// After adoption, runtime YAML is operator-owned and survives deployments.
// Structural configuration upgrades must be explicit migrations.
export function prepareConsoleConfig(previous, template) {
  if (!previous) return template;
  const config = YAML.parse(previous);
  // Explicit migration: "entry" is reserved by Koishi's root loader scope.
  if (config?.plugins?.['group:entry']) {
    if (config.plugins['group:qqbot']) throw new Error('Conflicting QQBot plugin groups.');
    config.plugins['group:qqbot'] = config.plugins['group:entry'];
    delete config.plugins['group:entry'];
    previous = YAML.stringify(config);
  }
  const entries = config?.plugins?.['group:qqbot'];
  if (!entries || !Object.keys(entries).some(key => key.replace(/^~/, '') === 'config:native-config')) return template;
  if (!config.plugins['group:qqbot']['./dist/plugins/management-console:management-console']) {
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
