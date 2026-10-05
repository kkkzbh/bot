import { describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { migrateNaturalTriggerPlugin } from '../../../../scripts/deploy/migrations/migrate-natural-trigger-plugin.mjs';
import { prepareConsoleConfig } from '../../../../scripts/deploy/migrations/prepare-console-config.mjs';

// The operator tree as deployed before the natural trigger plugins merged.
const deployed = `plugins:
  group:qqbot:
    group:intelligence:
      $label: 对话核心
      '@qqbot/natural-trigger-config:natural-trigger-config':
        $label: 自然触发
        enabled: true
        allowedGroupIds:
          - '829573670'
        mechanisms:
          alias:
            enabled: true
            aliases: [小祥]
      '@qqbot/presets:presets':
        $label: 人设与上下文
      '@qqbot/triggers-group-natural:natural-trigger':
        $label: 自然触发监听
      chatluna:0qm1bk:
        $label: ChatLuna 对话
`;

const intelligence = (source) => YAML.parse(source).plugins['group:qqbot']['group:intelligence'];

describe('natural trigger plugin merge', () => {
  it('keeps the settings, alias and position under the listener package and drops the listener entry', () => {
    const migrated = migrateNaturalTriggerPlugin(deployed);

    expect(Object.keys(intelligence(migrated))).toEqual([
      '$label',
      '@qqbot/triggers-group-natural:natural-trigger-config',
      '@qqbot/presets:presets',
      'chatluna:0qm1bk',
    ]);
    expect(intelligence(migrated)['@qqbot/triggers-group-natural:natural-trigger-config']).toEqual({
      $label: '自然触发',
      enabled: true,
      allowedGroupIds: ['829573670'],
      mechanisms: { alias: { enabled: true, aliases: ['小祥'] } },
    });
    expect(migrateNaturalTriggerPlugin(migrated)).toBe(migrated);
  });

  it.each([
    ['disabled', deployed.replace("'@qqbot/triggers-group-natural:natural-trigger'", "'~@qqbot/triggers-group-natural:natural-trigger'")],
    ['missing', deployed.replace(/ {6}'@qqbot\/triggers-group-natural:natural-trigger':\n {8}\$label: 自然触发监听\n/, '')],
  ])('keeps natural triggering off when the listener was %s', (_state, source) => {
    expect(Object.keys(intelligence(migrateNaturalTriggerPlugin(source))))
      .toContain('~@qqbot/triggers-group-natural:natural-trigger-config');
  });

  it('carries the listener filter onto the merged entry', () => {
    const filtered = deployed.replace("        $label: 自然触发监听\n", "        $label: 自然触发监听\n        $filter: { $eq: [{ $: platform }, onebot] }\n");
    const merged = intelligence(migrateNaturalTriggerPlugin(filtered))['@qqbot/triggers-group-natural:natural-trigger-config'];
    expect(merged.$filter).toEqual({ $eq: [{ $: 'platform' }, 'onebot'] });
    expect(merged.$label).toBe('自然触发');
  });

  it('refuses to merge when the listener entry has settings of its own', () => {
    const conflicting = deployed.replace("        $label: 自然触发监听\n", "        $label: 自然触发监听\n        enabled: false\n");
    expect(() => migrateNaturalTriggerPlugin(conflicting)).toThrow('reconcile');
  });

  it('runs as part of the deployment configuration preparation', () => {
    const operator = deployed.replace('  group:qqbot:\n', '  group:qqbot:\n    config:native-config: {}\n    \'@qqbot/management-console:management-console\': {}\n');
    const template = 'plugins:\n  group:qqbot:\n    config:native-config: {}\n    "@qqbot/management-console:management-console": {}\n';
    const prepared = prepareConsoleConfig(operator, template);
    expect(prepared).toContain('@qqbot/triggers-group-natural:natural-trigger-config');
    expect(prepared).not.toContain('@qqbot/natural-trigger-config');
    expect(prepared).not.toContain(':natural-trigger:');
  });
});
