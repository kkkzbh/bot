import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { addNtePlugin } from '../../../../scripts/deploy/migrations/add-nte-plugin.mjs';

const template = readFileSync('koishi.yml', 'utf8');
const source = `# operator config
plugins:
  group:qqbot:
    ~group:features:
      $filter: { $eq: [{ $: guildId }, '123'] }
      '@qqbot/genshin:custom': { autoSignEnabled: false }
`;

describe('NTE configuration adoption', () => {
  it('adds the feature once while retaining group disablement, filter, comments and existing values', () => {
    const result = addNtePlugin(source, template);
    const group = YAML.parse(result).plugins['group:qqbot']['~group:features'];
    expect(group['@qqbot/nte:nte']).toEqual(YAML.parse(template).plugins['group:qqbot']['group:features']['@qqbot/nte:nte']);
    expect(group['@qqbot/genshin:custom']).toEqual({ autoSignEnabled: false });
    expect(group.$filter).toEqual({ $eq: [{ $: 'guildId' }, '123'] });
    expect(result).toContain('# operator config');
    expect(addNtePlugin(result, template)).toBe(result);
  });

  it('preserves an existing renamed or disabled NTE entry in another group', () => {
    const configured = `plugins:\n  group:games:\n    '~@qqbot/nte:custom': { pollIntervalMs: 900000 }\n`;
    expect(addNtePlugin(configured, template)).toBe(configured);
  });

  it('rejects duplicate NTE instances and invalid target groups', () => {
    expect(() => addNtePlugin(`plugins:\n  '@qqbot/nte:a': {}\n  '~@qqbot/nte:b': {}\n`, template)).toThrow('more than once');
    expect(() => addNtePlugin('plugins:\n  group:qqbot: true\n', template)).toThrow('must be a mapping');
  });
});
