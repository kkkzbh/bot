import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import YAML from 'yaml';
import { z } from 'zod';

// Deployment-only migration. The old file remains available for rollback.
// The installer runs against the built application; tests pass the source schema.
// The model-based decision stage was retired; its threshold has no successor.
const RETIRED_FIELDS = ['modelDecision'];
const builtModule = () => createRequire(import.meta.url)('../../../dist/plugins/triggers/group-natural/index.js');
// Legacy files predate these settings; they start from the plugin defaults.
function withAddedSettings(config, defaults) {
  if (!config || typeof config !== 'object') return config;
  for (const field of RETIRED_FIELDS) delete config[field];
  if (config.mechanisms && typeof config.mechanisms === 'object') config.mechanisms.activity ??= defaults.mechanisms.activity;
  if (config.pacing && typeof config.pacing === 'object') config.pacing = { ...defaults.pacing, ...config.pacing };
  return config;
}
export function migrateNaturalTriggerSettings(source, env, baseDir, read = readFileSync, loadModule = builtModule) {
  const document = YAML.parseDocument(source);
  if (document.errors.length) throw new Error('Cannot migrate invalid Koishi YAML.');
  let changed = false;
  function visit(group) {
    if (!YAML.isMap(group)) return;
    for (const pair of group.items) {
      const key = String(pair.key.value).replace(/^~/, '');
      if (key.startsWith('group:')) { visit(pair.value); continue; }
      if (key.split(':')[0] !== '@qqbot/natural-trigger-config' || !YAML.isMap(pair.value)) continue;
      const settings = pair.value;
      for (const field of RETIRED_FIELDS) if (settings.delete(field)) changed = true;
      if (!settings.has('configPath')) continue;
      if (settings.items.some(item => String(item.key.value) !== 'configPath' && !String(item.key.value).startsWith('$'))) {
        throw new Error('Natural trigger configuration has both native settings and configPath; reconcile them before deployment.');
      }
      const binding = settings.get('configPath');
      if (typeof binding !== 'string' || !binding.trim()) throw new Error('Natural trigger configPath must be a nonempty path.');
      let path = binding;
      if (binding.includes('${{')) {
        if (binding.replace(/\s+/g, ' ').trim() !== "${{ env.QQBOT_NATURAL_TRIGGER_CONFIG_PATH || './.runtime/natural-trigger.json' }}") {
          throw new Error('Unsupported natural trigger configPath expression.');
        }
        path = env.QQBOT_NATURAL_TRIGGER_CONFIG_PATH || './.runtime/natural-trigger.json';
      }
      const saved = JSON.parse(read(resolve(baseDir, path), 'utf8'));
      const { naturalTriggerConfigSchema, Config } = loadModule();
      if (saved && typeof saved === 'object') withAddedSettings(saved.config, Config({}));
      const previous = z.object({
        schemaVersion: z.literal(1),
        savedRevision: z.number().int().positive(),
        appliedRevision: z.number().int().nonnegative(),
        updatedAt: z.string().datetime(),
        config: naturalTriggerConfigSchema,
      }).strict().refine(value => value.appliedRevision <= value.savedRevision)
        .parse(saved);
      settings.delete('configPath');
      for (const [field, value] of Object.entries(previous.config)) settings.set(field, document.createNode(value));
      changed = true;
    }
  }
  visit(document.get('plugins', true));
  return changed ? document.toString({ lineWidth: 0 }) : source;
}
