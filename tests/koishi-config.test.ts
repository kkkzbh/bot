import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import YAML from 'yaml';

const require = createRequire(import.meta.url);
const koishiRequire = createRequire(require.resolve('koishi'));
const { default: NodeLoader } = koishiRequire('@koishijs/loader');

describe('Koishi configuration identity', () => {
  it('preserves every configured instance ID through native loader normalization', () => {
    const config = YAML.parse(readFileSync(resolve('koishi.yml'), 'utf8'));
    // Use the native normalizer without constructing a loader or opening services.
    const state = { names: new Set(['entry']), migrateEntry: NodeLoader.prototype.migrateEntry };
    const plugins = structuredClone(config.plugins);
    state.migrateEntry('group', plugins);
    expect(plugins).toEqual(config.plugins);
  });
});
