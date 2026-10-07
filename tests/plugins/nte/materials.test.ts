import { expect, it } from 'vitest';
import { NteMaterialPlanner } from '../../../src/plugins/nte/materials.js';

it('uses the pinned level EXP rows and crosses breakthrough caps only when leveling past them', async () => {
  const planner = new NteMaterialPlanner();
  // DT_CharacterUpgradeDataTable: lv2=300, lv3=450, lv4=630, lv5=880.
  expect((await planner.plan('早雾', 1, 5)).costs).toEqual([{ name: '角色经验', quantity: 2260 }]);
  expect((await planner.plan('1003', 1, 20)).costs).toEqual([{ name: '角色经验', quantity: 100790 }]);
  expect((await planner.plan('早雾', 20, 30)).costs).toEqual([
    { name: '角色经验', quantity: 212450 }, { name: '模糊数符', quantity: 5 }, { name: '甲硬币', quantity: 25000 },
  ]);
  const plan = await planner.plan('早雾', 20, 40);
  expect(plan.costs).toContainEqual({ name: '模糊数符', quantity: 17 });
  expect(plan.costs).toContainEqual({ name: '甲硬币', quantity: 75000 });
  expect(plan.costs).toContainEqual({ name: '上膛骑士火花塞', quantity: 2 });
  expect(plan.version).toContain('1.4.5');
  expect(plan.description).toContain('甲硬币仅计突破消耗');
});

it.each([[0, 20], [20, 20], [30, 20], [1, 81], [1.5, 20]])('rejects unsupported level range %s to %s', async (from, to) => {
  await expect(new NteMaterialPlanner().plan('早雾', from, to)).rejects.toThrow('等级范围');
});

it('reports unsupported names instead of guessing another character', async () => {
  await expect(new NteMaterialPlanner().plan('不存在', 1, 20)).rejects.toThrow('没有角色');
});
