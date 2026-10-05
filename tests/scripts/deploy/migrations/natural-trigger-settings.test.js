import { describe, expect, it, vi } from 'vitest';
import YAML from 'yaml';
vi.mock('koishi', async () => {
  const { createRequire } = await import('node:module');
  return createRequire(import.meta.url)('koishi');
});
import { migrateNaturalTriggerSettings as migrateWith } from '../../../../scripts/deploy/migrations/migrate-natural-trigger-settings.mjs';
import * as naturalTriggerConfig from '../../../../src/plugins/triggers/group-natural/index.js';

const migrateNaturalTriggerSettings = (source, env, baseDir, read) => migrateWith(source, env, baseDir, read, () => naturalTriggerConfig);
const key = '~@qqbot/natural-trigger-config:custom';
function source(path = './saved.json', extra = {}) {
  return YAML.stringify({ plugins: { 'group:policies': { [key]: { $filter: { platform: 'onebot' }, configPath: path, ...extra } } } });
}
function saved(overrides = {}) {
  return JSON.stringify({ schemaVersion: 1, savedRevision: 3, appliedRevision: 2,
    updatedAt: '2026-09-24T00:00:00.000Z',
    config: {
      enabled: true,
      allowedGroupIds: ['100'],
      voiceAdmission: { enabled: false },
      mechanisms: {
        quote: { enabled: true },
        alias: { enabled: true, aliases: ['小祥'] },
        heuristic: { enabled: false },
        focus: { enabled: false, windowMs: 300000 },
        random: { enabled: false, probability: 0.05 },
      },
      modelDecision: { minConfidence: 0.62 },
      pacing: { minReplyIntervalMs: 2000 },
      antiSpam: { enabled: true, windowMs: 10000, threshold: 10, muteMs: 180000 },
    },
    ...overrides,
  });
}
describe('natural trigger native configuration migration', () => {
  it('preserves saved policy, disabled instances and metadata, resolving relative paths from the previous YAML', () => {
    const read = vi.fn(() => saved());
    const next = migrateNaturalTriggerSettings(source(), {}, '/previous/app', read);
    expect(read).toHaveBeenCalledWith('/previous/app/saved.json', 'utf8');
    const settings = YAML.parse(next).plugins['group:policies'][key];
    const { modelDecision: _retired, ...kept } = JSON.parse(saved()).config;
    const defaults = naturalTriggerConfig.Config({});
    expect(settings).toEqual({
      $filter: { platform: 'onebot' },
      ...kept,
      mechanisms: { ...kept.mechanisms, activity: defaults.mechanisms.activity },
      pacing: { ...defaults.pacing, ...kept.pacing },
    });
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
  it('drops the retired model decision settings from native configuration', () => {
    const native = YAML.stringify({ plugins: { 'group:intelligence': { '@qqbot/natural-trigger-config:natural-trigger-config': {
      enabled: true, modelDecision: { minConfidence: 0.62 }, pacing: { minReplyIntervalMs: 2000 },
    } } } });
    const next = migrateNaturalTriggerSettings(native, {}, '/old', () => { throw new Error('unexpected read'); });
    expect(YAML.parse(next).plugins['group:intelligence']['@qqbot/natural-trigger-config:natural-trigger-config'])
      .toEqual({ enabled: true, pacing: { minReplyIntervalMs: 2000 } });
    expect(migrateNaturalTriggerSettings(next, {}, '/old')).toBe(next);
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
