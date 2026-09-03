import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('removed affinity configuration', () => {
  it('does not load the affinity runtime plugin', () => {
    const content = readFileSync(resolve(process.cwd(), 'koishi.yml'), 'utf8');
    const affinityIndex = content.indexOf('./dist/plugins/affinity:affinity:');

    expect(affinityIndex).toBe(-1);
  });

  it('does not expose relationship events in the independent admin workspace', () => {
    const router = readFileSync(resolve(process.cwd(), 'apps/admin-web/src/router.ts'), 'utf8');
    const app = readFileSync(resolve(process.cwd(), 'apps/admin-web/src/App.vue'), 'utf8');

    expect(router).not.toContain("path: '/extensions/affinity'");
    expect(router).not.toContain("title: '关系事件'");
    expect(app).not.toContain("key: 'affinity'");
  });
});
