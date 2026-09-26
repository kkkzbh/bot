import { describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { prepareConsoleConfig } from '../scripts/prepare-console-config.mjs';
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
describe('native Console layout migration', () => {
  const layoutTemplate = [
    'plugins:',
    '  group:qqbot:',
    '    $label: 小祥',
    '    group:foundation:',
    '      $label: 系统底座',
    '      $collapsed: true',
    '      group:management:',
    '        config:native-config: {}',
    '        "@qqbot/management-console:management-console": {}',
    '      "@qqbot/campus-auth-core:campus-auth-core":',
    '        $label: 校园账号底座',
    '    group:campus:',
    '      $label: 校园服务',
    '      "@qqbot/hbu-jw:hbu-jw":',
    '        $label: 教务系统',
    '      "@qqbot/chaoxing:chaoxing":',
    '        $label: 学习通',
    '',
  ].join('\n');
  const flat = [
    'plugins:',
    '  group:qqbot:',
    '    $collapsed: true',
    '    "@qqbot/chaoxing:chaoxing":',
    '      allowedGroups: "1"',
    '    config:native-config: {}',
    '    ~@qqbot/campus-auth-core:campus-auth-core:',
    '      maxBindingAttempts: 3',
    '    "@qqbot/management-console:management-console": {}',
    '    "@qqbot/hbu-jw:1a2b3c":',
    '      $label: 我的教务',
    '    custom-plugin:x: {}',
    '',
  ].join('\n');

  it('regroups a flat operator tree into the labeled template layout without losing operator settings', () => {
    const root = YAML.parse(prepareConsoleConfig(flat, layoutTemplate)).plugins['group:qqbot'];
    expect(Object.keys(root)).toEqual(['$label', 'group:foundation', 'group:campus', 'custom-plugin:x']);
    const foundation = root['group:foundation'];
    expect(foundation.$collapsed).toBe(true);
    expect(Object.keys(foundation)).toEqual(['$label', '$collapsed', 'group:management', '~@qqbot/campus-auth-core:campus-auth-core']);
    expect(foundation['~@qqbot/campus-auth-core:campus-auth-core']).toEqual({ $label: '校园账号底座', maxBindingAttempts: 3 });
    expect(Object.keys(root['group:campus'])).toEqual(['$label', '@qqbot/hbu-jw:1a2b3c', '@qqbot/chaoxing:chaoxing']);
    expect(root['group:campus']['@qqbot/hbu-jw:1a2b3c'].$label).toBe('我的教务');
    expect(root['group:campus']['@qqbot/chaoxing:chaoxing']).toEqual({ $label: '学习通', allowedGroups: '1' });
  });

  it('is idempotent and leaves operator regrouping alone after adoption', () => {
    const once = prepareConsoleConfig(flat, layoutTemplate);
    expect(prepareConsoleConfig(once, layoutTemplate)).toBe(once);
    const regrouped = once.replace('group:campus:', 'group:mine:');
    expect(prepareConsoleConfig(regrouped, layoutTemplate)).toBe(regrouped);
  });
});
describe('native Console plugin adoption', () => {
  const sandboxTemplate = [
    'plugins:',
    '  group:qqbot:',
    '    group:management:',
    '      console:agent-console: {}',
    '      sandbox:sandbox:',
    '        $label: 沙盒',
    '      config:native-config: {}',
    '      "@qqbot/management-console:management-console": {}',
    '',
  ].join('\n');
  const operator = [
    'plugins:',
    '  group:qqbot:',
    '    group:management:',
    '      console:agent-console:',
    '        open: false',
    '      config:native-config: {}',
    '      "@qqbot/management-console:management-console": {}',
    '',
  ].join('\n');

  it('adds a new template plugin next to its template neighbour and keeps it once', () => {
    const adopted = prepareConsoleConfig(operator, sandboxTemplate);
    const management = YAML.parse(adopted).plugins['group:qqbot']['group:management'];
    expect(Object.keys(management)).toEqual(['console:agent-console', 'sandbox:sandbox', 'config:native-config', '@qqbot/management-console:management-console']);
    expect(management['sandbox:sandbox'].$label).toBe('沙盒');
    expect(management['console:agent-console'].open).toBe(false);
    expect(prepareConsoleConfig(adopted, sandboxTemplate)).toBe(adopted);
  });

  it('keeps an operator-disabled plugin disabled', () => {
    const disabled = operator.replace('      config:native-config: {}', '      ~sandbox:sandbox: {}\n      config:native-config: {}');
    const management = YAML.parse(prepareConsoleConfig(disabled, sandboxTemplate)).plugins['group:qqbot']['group:management'];
    expect(Object.keys(management).filter(key => key.includes('sandbox'))).toEqual(['~sandbox:sandbox']);
  });
});


describe('group summary deployment', () => {
  it('adopts the command plugin without overwriting configured groups', () => {
    const template = `plugins:
  group:qqbot:
    config:native-config: {}
    "@qqbot/management-console:management-console": {}
    group:conversation:
      "@qqbot/group-summary:group-summary":
        allowedGroups: []
        maxMessages: 10000
`;
    const previous = template.replace(/    group:conversation:[\s\S]*/, '');
    const adopted = prepareConsoleConfig(previous, template);
    const root = YAML.parse(adopted).plugins['group:qqbot'];
    expect(root['group:conversation']['@qqbot/group-summary:group-summary']).toMatchObject({ maxMessages: 10000 });
    const configured = adopted.replace('allowedGroups: []', 'allowedGroups: ["100"]');
    expect(prepareConsoleConfig(configured, template)).toBe(configured);
  });
});
