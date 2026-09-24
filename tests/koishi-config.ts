import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import YAML from 'yaml';

export function readConfiguredPlugins(): Record<string, Record<string, unknown>> {
  const config = YAML.parse(readFileSync(resolve('koishi.yml'), 'utf8'));
  function collect(group: Record<string, Record<string, unknown>>): Array<[string, Record<string, unknown>]> {
    return Object.entries(group).flatMap(([key, value]) => {
      if (key.startsWith('$') || key.startsWith('~')) return [];
      return key.startsWith('group:') ? collect(value as Record<string, Record<string, unknown>>) : [[key, value]];
    });
  }
  return Object.fromEntries(collect(config.plugins));
}
