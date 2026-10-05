import { describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { createRequire } from 'node:module';
import { featureFilter, migrateFeatureCommands } from '../../../../scripts/deploy/migrations/migrate-feature-commands.mjs';
import { prepareConsoleConfig } from '../../../../scripts/deploy/migrations/prepare-console-config.mjs';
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
    '      requestIntervalMs: 900',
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
    expect(root['group:campus']['@qqbot/chaoxing:chaoxing']).toEqual({ $label: '学习通', requestIntervalMs: 900 });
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

  it('backfills the memory service bindings into an adopted memory plugin once', () => {
    const template = [
      'plugins:',
      '  group:qqbot:',
      '    group:management:',
      '      config:native-config: {}',
      '      "@qqbot/management-console:management-console": {}',
      '    group:conversation:',
      '      "@qqbot/memory:memory":',
      '        retentionDays: 30',
      "        embeddingBaseUrl: ${{ env.QQBOT_EMBEDDING_BASE_URL || '' }}",
      "        embeddingApiKey: ${{ env.LLAMA_API_KEY || '' }}",
      '',
    ].join('\n');
    const adopted = template.replace("        embeddingBaseUrl: ${{ env.QQBOT_EMBEDDING_BASE_URL || '' }}\n        embeddingApiKey: ${{ env.LLAMA_API_KEY || '' }}\n", '        retentionDays: 14\n').replace('        retentionDays: 30\n', '');
    const migrated = prepareConsoleConfig(adopted, template);
    expect(YAML.parse(migrated).plugins['group:qqbot']['group:conversation']['@qqbot/memory:memory']).toEqual({
      retentionDays: 14,
      embeddingBaseUrl: "${{ env.QQBOT_EMBEDDING_BASE_URL || '' }}",
      embeddingApiKey: "${{ env.LLAMA_API_KEY || '' }}",
    });
    expect(prepareConsoleConfig(migrated, template)).toBe(migrated);
  });

  it('keeps an operator-disabled plugin disabled', () => {
    const disabled = operator.replace('      config:native-config: {}', '      ~sandbox:sandbox: {}\n      config:native-config: {}');
    const management = YAML.parse(prepareConsoleConfig(disabled, sandboxTemplate)).plugins['group:qqbot']['group:management'];
    expect(Object.keys(management).filter(key => key.includes('sandbox'))).toEqual(['~sandbox:sandbox']);
  });
});


describe('group summary deployment', () => {
  it('adopts the command plugin without overwriting configured settings', () => {
    const template = `plugins:
  group:qqbot:
    config:native-config: {}
    "@qqbot/management-console:management-console": {}
    group:conversation:
      "@qqbot/group-summary:group-summary":
        maxMessages: 10000
`;
    const previous = template.replace(/    group:conversation:[\s\S]*/, '');
    const adopted = prepareConsoleConfig(previous, template);
    const root = YAML.parse(adopted).plugins['group:qqbot'];
    expect(root['group:conversation']['@qqbot/group-summary:group-summary']).toMatchObject({ maxMessages: 10000 });
    const configured = adopted.replace('maxMessages: 10000', 'maxMessages: 500');
    expect(prepareConsoleConfig(configured, template)).toBe(configured);
  });
});

describe('native feature command migration', () => {
  const require = createRequire(import.meta.url);
  const { executeEval } = require(require.resolve('minato', { paths: [require.resolve('koishi')] }));
  const operator = `plugins:
  group:qqbot:
    config:native-config: {}
    "@qqbot/management-console:management-console": {}
    group:campus:
      "@qqbot/hbu-jw:hbu-jw":
        $label: 教务系统
        bindPagePath: /jw/bind
        allowedGroups: 100,group:200,100
        naturalTriggerEnabled: true
        naturalTriggerGroups: 100
      "~@qqbot/zyh:zyh":
        allowedGroups: ""
        naturalTriggerEnabled: false
      "@qqbot/genshin:genshin":
        allowedGroups: 300
    group:conversation:
      "@qqbot/group-summary:group-summary":
        allowedGroups: []
        maxMessages: 500
      "@qqbot/anti-recall:anti-recall":
        allowedGroups: 100
`;

  it('turns each group whitelist into the plugin filter and clears the root prefix', () => {
    const migrated = migrateFeatureCommands(operator);
    const config = YAML.parse(migrated);
    const campus = config.plugins['group:qqbot']['group:campus'];
    expect(config.prefix).toEqual([]);
    expect(Object.keys(config)).toEqual(['prefix', 'plugins']);
    expect(campus['@qqbot/hbu-jw:hbu-jw']).toEqual({ $label: '教务系统', $filter: featureFilter(['100', '200']), bindPagePath: '/jw/bind' });
    expect(campus['~@qqbot/zyh:zyh']).toEqual({ $filter: featureFilter([]) });
    expect(campus['@qqbot/genshin:genshin']).toEqual({ $filter: featureFilter(['300']) });
    const conversation = config.plugins['group:qqbot']['group:conversation'];
    expect(conversation['@qqbot/group-summary:group-summary']).toEqual({ maxMessages: 500 });
    expect(conversation['@qqbot/anti-recall:anti-recall']).toEqual({ allowedGroups: 100 });
    expect(migrateFeatureCommands(migrated)).toBe(migrated);
  });

  it.each([
    [['100', '200'], { isDirect: true }, true],
    [['100', '200'], { isDirect: false, guildId: '200' }, true],
    [['100', '200'], { isDirect: false, guildId: '300' }, false],
    [[], { isDirect: true }, true],
    [[], { isDirect: false, guildId: '100' }, false],
  ])('admits sessions like the previous whitelist: groups=%j session=%j', (groups, session, admitted) => {
    expect(executeEval({ _: session }, featureFilter(groups))).toBe(admitted);
  });

  it('keeps an operator prefix and restricts a configured summary whitelist', () => {
    const migrated = migrateFeatureCommands(`prefix: ["/"]\n${operator.replace('allowedGroups: []', 'allowedGroups: [100]')}`);
    const config = YAML.parse(migrated);
    expect(config.prefix).toEqual(['/']);
    expect(config.plugins['group:qqbot']['group:conversation']['@qqbot/group-summary:group-summary'])
      .toEqual({ $filter: featureFilter(['100']), maxMessages: 500 });
  });

  it('runs during deployment preparation', () => {
    const prepared = YAML.parse(prepareConsoleConfig(operator, template));
    expect(prepared.prefix).toEqual([]);
    expect(prepared.plugins['group:qqbot']['group:campus']['@qqbot/genshin:genshin']).toEqual({ $filter: featureFilter(['300']) });
  });

  it.each([
    ['a whitelist next to an existing plugin filter', operator.replace('        allowedGroups: 300', '        $filter: { $eq: [{ $: isDirect }, true] }\n        allowedGroups: 300'), 'reconcile'],
    ['an unresolved environment binding', operator.replace('allowedGroups: 300', "allowedGroups: ${{ env.GENSHIN_ALLOWED_GROUPS || '' }}"), 'literal group ids'],
  ])('refuses %s', (_label, source, message) => {
    expect(() => migrateFeatureCommands(source)).toThrow(message);
  });
});
