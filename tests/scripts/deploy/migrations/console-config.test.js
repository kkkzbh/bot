import { describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { prepareConsoleConfig } from '../../../../scripts/deploy/migrations/prepare-console-config.mjs';
import { createTemporaryDirectory } from '../../../support/temporary-directory.js';

const template = 'plugins:\n  group:qqbot:\n    config:native-config: {}\n    "@qqbot/management-console:management-console": {}\n';

describe('native Console configuration deployment', () => {
  it('adopts the configured template once and preserves subsequent operator edits across deployment', () => {
    expect(prepareConsoleConfig(null, template)).toBe(template);
    expect(prepareConsoleConfig('plugins: {}', template)).toBe(template);
    const configured = template + '    status:native-status:\n      tickInterval: 12000\n';
    const adopted = prepareConsoleConfig(configured, template);
    expect(YAML.parse(adopted).plugins['group:qqbot']['status:native-status'].tickInterval).toBe(12000);
    expect(prepareConsoleConfig(adopted, template)).toBe(adopted);
  });

  it('fails explicitly when native management is incomplete or disabled', () => {
    expect(() => prepareConsoleConfig('plugins:\n  group:qqbot:\n    config:native-config: {}\n', template)).toThrow('incomplete');
    const disabled = template.replace('"@qqbot/management-console', '"~@qqbot/management-console');
    expect(() => prepareConsoleConfig(disabled, template)).toThrow('incomplete');
  });

  it('preserves operator regrouping of native management plugins', () => {
    const configured = template.replace('group:qqbot', 'group:management');
    expect(prepareConsoleConfig(configured, template)).toBe(configured);
  });

  it.each([
    ['the group:entry plugin group', template.replace('group:qqbot', 'group:entry')],
    ['path-based local plugin keys', template + '    ./dist/plugins/reply:voice: {}\n'],
    ['a natural trigger configPath', template + '    "@qqbot/natural-trigger-config:natural-trigger-config":\n      configPath: ./.runtime/natural-trigger.json\n'],
  ])('stops a deployment over a config that still uses %s', (layout, configured) => {
    expect(() => prepareConsoleConfig(configured, template)).toThrow(`still uses ${layout}`);
  });

  it('rewrites the next application config in place from the installer command line', () => {
    const dir = createTemporaryDirectory('console-config-');
    const previous = join(dir, 'previous.yml');
    const next = join(dir, 'next.yml');
    const operator = template + '    status:native-status:\n      tickInterval: 6000\n';
    writeFileSync(previous, operator);
    writeFileSync(next, template);

    const result = spawnSync(process.execPath, [resolve('scripts/deploy/migrations/prepare-console-config.mjs'), previous, next], { encoding: 'utf8' });

    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(next, 'utf8')).toBe(operator);
    expect(readFileSync(previous, 'utf8')).toBe(operator);
  });
});
