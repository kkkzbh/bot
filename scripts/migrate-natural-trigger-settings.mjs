import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import YAML from 'yaml';
import { z } from 'zod';

// Deployment-only migration. The old file remains available for rollback.
// The installer runs against the built application; tests pass the source schema.
const builtSchema = () => createRequire(import.meta.url)('../dist/plugins/natural-trigger-config/index.js').naturalTriggerConfigSchema;
export function migrateNaturalTriggerSettings(source, env, baseDir, read = readFileSync, loadSchema = builtSchema) {
  const document = YAML.parseDocument(source);
  if (document.errors.length) throw new Error('Cannot migrate invalid Koishi YAML.');
  let changed = false;
  function visit(group) {
    if (!YAML.isMap(group)) return;
    for (const pair of group.items) {
      const key = String(pair.key.value).replace(/^~/, '');
      if (key.startsWith('group:')) { visit(pair.value); continue; }
      if (key.split(':')[0] !== '@qqbot/natural-trigger-config' || !YAML.isMap(pair.value) || !pair.value.has('configPath')) continue;
      const settings = pair.value;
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
      const naturalTriggerConfigSchema = loadSchema();
      const previous = z.object({
        schemaVersion: z.literal(1),
        savedRevision: z.number().int().positive(),
        appliedRevision: z.number().int().nonnegative(),
        updatedAt: z.string().datetime(),
        config: naturalTriggerConfigSchema,
      }).strict().refine(value => value.appliedRevision <= value.savedRevision)
        .parse(JSON.parse(read(resolve(baseDir, path), 'utf8')));
      settings.delete('configPath');
      for (const [field, value] of Object.entries(previous.config)) settings.set(field, document.createNode(value));
      changed = true;
    }
  }
  visit(document.get('plugins', true));
  return changed ? document.toString({ lineWidth: 0 }) : source;
}
