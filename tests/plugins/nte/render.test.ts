import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { buildNteQueryView, buildNteSummaryView, nteCardContext, renderNteCardHtml } from '../../../src/plugins/nte/render.js';
import type { NteQueryKind, NteQueryResult } from '../../../src/plugins/nte/contracts.js';

const data = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures/display-records.json'), 'utf8'));
const role = { uid: '100001', nickname: '演示鉴定师', serverId: null, serverName: null };
const result = (kind: NteQueryKind): NteQueryResult => ({ kind, role, fetchedAt: Date.UTC(2026, 9, 7), data: data[kind] });

it('keeps null resource values and false ownership distinct from zero and owned', () => {
  const home = result('home');
  home.data = { staminaValue: 0, staminaMaxValue: 240, citystaminaValue: null, citystaminaMaxValue: 100 };
  expect(buildNteQueryView(home)).toMatchObject({ kind: 'status', pixel: { current: 0, max: 240 }, vitality: { current: null, max: 100 } });
  const area = buildNteQueryView(result('areas'));
  expect(area).toMatchObject({ areas: [{ details: [{ progress: 15 }, { progress: null }] }] });
  const house = buildNteQueryView(result('houses'));
  expect(house).toMatchObject({ ownedCount: 0, unknownCount: 0, houses: [{ owned: false, residents: [] }] });
  expect(renderNteCardHtml(house)).toContain('未拥有');
});

it('preserves decimal averages, S-record timestamps and the available gacha scope', () => {
  const view = buildNteQueryView(result('gacha'));
  expect(view).toMatchObject({ pools: [{ average: '60.50' }], details: [{ obtainedAt: 1790812800000 }] });
  const context = nteCardContext(view);
  expect(context).toContain('60.50');
  expect(context).toContain('S');
  expect(renderNteCardHtml(view)).toContain('接口不提供当前垫抽数');
});

it('selects a character by exact ID/name, rejects invalid pages and escapes provider-controlled HTML', () => {
  expect(buildNteQueryView(result('characters'), { selector: '早雾' })).toMatchObject({ kind: 'character', character: { id: '1003', fork: 'none', suit: 'none' } });
  expect(() => buildNteQueryView(result('characters'), { page: 2 })).toThrow('共 1 页');
  expect(() => buildNteQueryView(result('characters'), { selector: '雾' })).toThrow('相近');
  const html = renderNteCardHtml(buildNteSummaryView('<script>alert(1)</script>', ['<img src=x onerror=alert(1)>']));
  expect(html).toContain('&lt;script&gt;');
  expect(html).not.toContain('<img src=x');
});

it('marks claimed, claimable and future sign rewards using the provider day count', () => {
  const view = buildNteQueryView(result('sign-calendar'));
  if (view.kind !== 'sign') throw new Error('Expected sign calendar');
  expect(view.rewards.slice(4, 8).map(item => item.state)).toEqual(['signed', 'signed', 'today', 'future']);
});

it.each(Object.keys(data) as NteQueryKind[])('builds %s using the shared visible-view/history contract', kind => {
  const view = buildNteQueryView(result(kind));
  expect(renderNteCardHtml(view)).toContain('id="nte-card"');
  expect(nteCardContext(view)).toContain('100001');
});
