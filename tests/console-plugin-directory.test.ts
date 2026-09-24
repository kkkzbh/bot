import { describe, expect, it } from 'vitest';
import { listConfiguredPlugins } from '../apps/admin-web/src/plugin-directory.js';

describe('native plugin directory', () => {
  it('resolves instance links across regrouping and never projects configuration values', () => {
    expect(listConfiguredPlugins({
      'group:campus': { $label: '校园', '@qqbot/hbu-jw:custom-id': { token: 'private' } },
      '@qqbot/chaoxing:instance-two': {},
    })).toEqual([
      { name: '@qqbot/hbu-jw', id: 'custom-id', enabled: true },
      { name: '@qqbot/chaoxing', id: 'instance-two', enabled: true },
    ]);
  });
  it('reports disabled ancestors and individual disabled instances', () => {
    expect(listConfiguredPlugins({
      '~group:campus': { 'group:nested': { '@qqbot/hbu-jw:jw': {} } },
      '~@qqbot/chaoxing:cx': {},
      '@qqbot/zyh:zyh': {},
    }).map(item => [item.id, item.enabled])).toEqual([['jw', false], ['cx', false], ['zyh', true]]);
  });
});
