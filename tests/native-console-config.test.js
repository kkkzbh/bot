import { describe, expect, it } from 'vitest';
import { prepareConsoleConfig } from '../scripts/prepare-console-config.mjs';
const template = 'plugins:\n  group:qqbot:\n    config:native-config: {}\n    "@qqbot/management-console:management-console": {}\n';
describe('native Console configuration deployment', () => {
  it('adopts the configured template once and preserves subsequent operator edits across deployment', () => {
    expect(prepareConsoleConfig(null, template)).toBe(template);
    expect(prepareConsoleConfig('plugins: {}', template)).toBe(template);
    const configured = template + '    status:native-status:\n      tickInterval: 12000\n';
    expect(prepareConsoleConfig(configured, template)).toBe(configured);
  });
  it('fails explicitly when native management is incomplete', () => {
    expect(() => prepareConsoleConfig('plugins:\n  group:qqbot:\n    config:native-config: {}\n', template)).toThrow('incomplete');
  });
  it('migrates the reserved loader group without losing operator settings', () => {
    const configured = template.replace('group:qqbot', 'group:entry') + '    status:native-status:\n      tickInterval: 6000\n';
    const migrated = prepareConsoleConfig(configured, template);
    expect(migrated).toContain('group:qqbot:');
    expect(migrated).not.toContain('group:entry:');
    expect(migrated).toContain('tickInterval: 6000');
  });
  it('migrates local plugin packages while retaining disabled state and operator values', () => {
    const configured = template.replace('"@qqbot/management-console:management-console"', './dist/plugins/management-console:management-console')
      + '    ~./dist/plugins/reply:voice:\n      voiceOutputEnabled: false\n';
    const migrated = prepareConsoleConfig(configured, template);
    expect(migrated).toContain('@qqbot/management-console:management-console');
    expect(migrated).toContain('~@qqbot/reply:voice');
    expect(migrated).toContain('voiceOutputEnabled: false');
    expect(migrated).not.toContain('./dist/plugins/');
  });
  it('preserves operator regrouping of native management plugins', () => {
    const configured = template.replace('group:qqbot', 'group:management');
    expect(prepareConsoleConfig(configured, template)).toBe(configured);
  });
});
