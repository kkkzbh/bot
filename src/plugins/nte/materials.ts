import { createHash } from 'node:crypto';
import type { NteMaterialPlan } from './contracts.js';
import { NTE_CHARACTER_GROWTH as DATA, NTE_CHARACTER_GROWTH_CHECKSUM } from './data/character-growth.js';

/** Versioned, local arithmetic: a calculation never changes with a live upstream response. */
export class NteMaterialPlanner {
  constructor() {
    if (createHash('sha256').update(JSON.stringify(DATA)).digest('hex') !== NTE_CHARACTER_GROWTH_CHECKSUM) {
      throw new Error('异环养成数据校验失败，请重新生成版本数据。');
    }
  }

  async listCharacters(): Promise<Array<{ id: string; name: string }>> {
    return DATA.characters.map(character => ({ id: character.id, name: character.name }));
  }

  async plan(query: string, fromLevel: number, toLevel: number): Promise<NteMaterialPlan> {
    if (!Number.isInteger(fromLevel) || !Number.isInteger(toLevel)
      || fromLevel < 1 || toLevel > DATA.maxLevel || toLevel <= fromLevel) {
      throw new Error(`等级范围需满足 1 ≤ 当前等级 < 目标等级 ≤ ${DATA.maxLevel}。`);
    }
    const normalized = query.trim().normalize('NFKC').toLowerCase();
    const matches = DATA.characters.filter(character => [character.id, character.name, ...character.aliases]
      .some(value => value.normalize('NFKC').toLowerCase() === normalized));
    if (!matches.length) throw new Error(`版本资料中没有角色“${query}”，发送“异环养成”查看支持的角色。`);
    if (matches.length > 1) throw new Error(`名称对应多个角色，请使用：${matches.map(character => `${character.name}（${character.id}）`).join('、')}。`);
    const [character] = matches;
    const exp = DATA.levelExp.filter(row => row.level > fromLevel && row.level <= toLevel).reduce((sum, row) => sum + row.exp, 0);
    const costs = new Map<string, { name: string; quantity: number }>();
    // Reaching a cap needs no breakthrough; going past it does. At a cap, assume breakthrough is pending.
    const breakthroughs = character.breakthroughs.filter(stage => stage.level >= fromLevel && stage.level < toLevel);
    for (const stage of breakthroughs) for (const item of stage.items) {
      const previous = costs.get(item.id);
      costs.set(item.id, { name: item.name, quantity: (previous?.quantity ?? 0) + item.quantity });
    }
    const book = DATA.expItems[2];
    return {
      characterId: character.id, characterName: character.name, fromLevel, toLevel,
      costs: [{ name: '角色经验', quantity: exp }, ...costs.values()], version: DATA.dataVersion, sourceUrl: DATA.sourceUrl,
      description: [
        `按当前等级零经验计算；经验约合 ${Math.ceil(exp / book.exp)} 本${book.name}（每本 ${book.exp.toLocaleString('zh-CN')} 经验）。`,
        breakthroughs.length ? `包含 ${breakthroughs.map(stage => stage.level).join('、')} 级突破；当前处于突破等级时按尚未突破计算，已完成的材料可扣除。` : '此区间无需跨越突破等级。',
        '甲硬币仅计突破消耗；技能、弧盘、空幕和喂经验材料时的甲硬币消耗未计入。数据版本标明为 Global，国服差异需以游戏内为准。',
      ].join('\n'),
    };
  }
}
