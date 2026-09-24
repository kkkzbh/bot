import { describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import YAML from 'yaml';
import { migrateNaturalTriggerSettings } from '../scripts/migrate-natural-trigger-settings.mjs';

const { Config } = createRequire(import.meta.url)('../dist/plugins/natural-trigger-config/index.js');
const key = '~@qqbot/natural-trigger-config:custom';
function source(path = './saved.json', extra = {}) {
  return YAML.stringify({ plugins: { 'group:policies': { [key]: { $filter: { platform: 'onebot' }, configPath: path, ...extra } } } });
}
function saved(overrides = {}) {
  return JSON.stringify({ schemaVersion: 1, savedRevision: 3, appliedRevision: 2,
    updatedAt: '2026-09-24T00:00:00.000Z',
    config: Config({ enabled: true, allowedGroupIds: ['100'], mechanisms: { alias: { enabled: true, aliases: ['小祥'] } } }),
    ...overrides,
  });
}
describe('natural trigger native configuration migration', () => {
  it('preserves saved policy, disabled instances and metadata, resolving relative paths from the previous YAML', () => {
    const read = vi.fn(() => saved());
    const next = migrateNaturalTriggerSettings(source(), {}, '/previous/app', read);
    expect(read).toHaveBeenCalledWith('/previous/app/saved.json', 'utf8');
    const settings = YAML.parse(next).plugins['group:policies'][key];
    expect(settings).toEqual({ $filter: { platform: 'onebot' }, ...JSON.parse(saved()).config });
    expect(migrateNaturalTriggerSettings(next, {}, '/previous/app', read)).toBe(next);
    expect(read).toHaveBeenCalledTimes(1);
  });
  it('resolves the recognized environment binding without evaluating expressions', () => {
    const read = vi.fn(() => saved());
    const input = source("${{ env.QQBOT_NATURAL_TRIGGER_CONFIG_PATH || './.runtime/natural-trigger.json' }}");
    migrateNaturalTriggerSettings(input, { QQBOT_NATURAL_TRIGGER_CONFIG_PATH: '/data/custom.json' }, '/old', read);
    expect(read).toHaveBeenLastCalledWith('/data/custom.json', 'utf8');
    migrateNaturalTriggerSettings(input, {}, '/old', read);
    expect(read).toHaveBeenLastCalledWith('/old/.runtime/natural-trigger.json', 'utf8');
    expect(() => migrateNaturalTriggerSettings(source('${{ arbitrary() }}'), {}, '/old', read)).toThrow('Unsupported');
  });
  it('stops deployment for missing, invalid, future-version or conflicting configuration', () => {
    const missing = () => { throw new Error('ENOENT'); };
    expect(() => migrateNaturalTriggerSettings(source(), {}, '/old', missing)).toThrow('ENOENT');
    for (const data of ['{', '{}', saved({ schemaVersion: 2 }), saved({ appliedRevision: 4 }), saved({ config: { enabled: true } })]) {
      expect(() => migrateNaturalTriggerSettings(source(), {}, '/old', () => data)).toThrow();
    }
    expect(() => migrateNaturalTriggerSettings(source('./saved.json', { enabled: false }), {}, '/old', () => saved())).toThrow('both native settings');
  });
});
