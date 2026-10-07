import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { FeatureMenuPuppeteerLike } from '../../shared/feature-menu.js';
import { NteAssetCache, nteAssetUrl, parseNteImageUrl } from './assets.js';
import type { NteQueryKind, NteQueryResult } from './contracts.js';
import { NTE_CHARACTER_GROWTH } from './data/character-growth.js';

export interface NteRenderedCard {
  image: Buffer;
  contextText: string;
}

export interface NteQueryRenderOptions {
  selector?: string;
  page?: number;
  variant?: 'status' | 'profile';
}

export type NteRenderErrorCode = 'malformed_data' | 'invalid_option' | 'page_out_of_range' | 'character_not_found' | 'character_ambiguous' | 'render_failed';

/** User-facing render failure; `message` is safe to show in chat. */
export class NteRenderError extends Error {
  constructor(readonly code: NteRenderErrorCode, message: string) {
    super(message);
    this.name = 'NteRenderError';
  }
}

const MISSING = '未提供';
const CARD_WIDTH = 960;
const PAGE_SIZE = { roster: 12, gacha: 12, areas: 4, achievements: 12, houses: 4, vehicles: 6 } as const;
const SUMMARY_IMAGE_LIMIT = 6;

// ---------------------------------------------------------------------------
// View model
// ---------------------------------------------------------------------------

export interface NteIdentityView {
  nickname: string;
  uid: string;
  server: string | null;
  level: number | null;
  avatarUrl: string | null;
}

export interface NtePageView { page: number; pages: number; total: number; unit: string }
export interface NteMeterView { label: string; current: number | null; max: number | null }
export interface NteStatView { name: string | null; value: string | null; iconUrl: string | null }
export interface NteSkillView { name: string | null; level: number | null; maxLevel: number | null; iconUrl: string | null }
export interface NteQualityView { letter: 'S' | 'A' | 'B' | 'C' | 'N'; rank: number }

export interface NteCharacterSummaryView {
  id: string | null;
  name: string;
  quality: NteQualityView | null;
  level: number | null;
  slev: number | null;
  awakenLevel: number | null;
  element: string | null;
  elementIconUrl: string | null;
  groupIconUrl: string | null;
  avatarUrl: string | null;
}

export interface NteForkView {
  name: string | null;
  quality: NteQualityView | null;
  level: number | null;
  breakthrough: number | null;
  slev: number | null;
  buffName: string | null;
  buffText: string | null;
  properties: NteStatView[] | null;
  iconUrl: string | null;
}

export interface NteDriveView { name: string | null; level: number | null; iconUrl: string | null; main: NteStatView[] | null; subs: NteStatView[] | null }
export interface NteSuitView { name: string | null; drives: NteDriveView[] | null }

export interface NteCharacterDetailView extends NteCharacterSummaryView {
  likeability: number | null;
  portraitUrl: string | null;
  awakenEffects: boolean[] | null;
  properties: NteStatView[] | null;
  skills: NteSkillView[] | null;
  citySkills: NteSkillView[] | null;
  fork: NteForkView | 'none' | null;
  suit: NteSuitView | 'none' | null;
}

export interface NteCollectionView { label: string; owned: number | null; total: number | null; showName: string | null; imageUrl: string | null }
export interface NteProgressView { name: string; progress: number | null; total: number | null; imageUrl: string | null }
export interface NteAreaView extends NteProgressView { details: Array<{ name: string; progress: number | null; total: number | null }> | null }
export interface NteGachaPoolView { name: string; drawCount: number | null; rareCount: number | null; average: string | null; playerOver: string | null }
export interface NteGachaDetailView { pool: string; kind: 'character' | 'fork' | 'unknown'; charId: string | null; rareCount: number | null; obtainedAt: number | null; date: string | null; iconUrl: string | null }
export interface NteHouseView {
  name: string;
  location: string | null;
  owned: boolean | null;
  imageUrl: string | null;
  residents: Array<{ avatarUrl: string | null }> | null;
  furniture: { owned: number; total: number; unknown: number; ownedNames: string[] } | null;
}
export interface NteVehicleView {
  name: string;
  owned: boolean | null;
  imageUrl: string | null;
  base: NteStatView[] | null;
  advanced: Array<{ name: string | null; value: number | null; max: number | null; valueText: string | null; maxText: string | null }> | null;
  modelCount: number | null;
}
export interface NteSignRewardView { day: number; name: string | null; count: number | null; iconUrl: string | null; state: 'signed' | 'today' | 'future' | 'unknown' }

interface NteCardBase {
  title: string;
  subtitle?: string;
  identity?: NteIdentityView;
  fetchedAt?: number;
  page?: NtePageView;
}

export type NteCardView = NteCardBase & (
  | { kind: 'status'; pixel: NteMeterView; vitality: NteMeterView; activity: NteMeterView; weekly: NteMeterView }
  | {
    kind: 'profile';
    worldLevel: number | null;
    tycoonLevel: number | null;
    loginDays: number | null;
    characterCount: number | null;
    achievement: { done: number | null; total: number | null } | null;
    areas: NteProgressView[] | null;
    collections: NteCollectionView[];
    characters: NteCharacterSummaryView[] | null;
  }
  | { kind: 'roster'; characters: NteCharacterSummaryView[] }
  | { kind: 'character'; character: NteCharacterDetailView }
  | { kind: 'gacha'; luckTitle: string | null; pools: NteGachaPoolView[]; details: NteGachaDetailView[] }
  | { kind: 'areas'; areas: NteAreaView[] }
  | { kind: 'achievements'; done: number | null; total: number | null; medals: { gold: number | null; silver: number | null; bronze: number | null }; categories: NteProgressView[] }
  | { kind: 'houses'; houses: NteHouseView[]; ownedCount: number; unknownCount: number }
  | { kind: 'vehicles'; owned: number | null; total: number | null; showName: string | null; vehicles: NteVehicleView[] }
  | { kind: 'sign'; month: number | null; day: number | null; days: number | null; reSignCount: number | null; todaySigned: boolean | null; rewards: NteSignRewardView[] }
  | { kind: 'menu'; items: Array<{ command: string; description: string }> }
  | { kind: 'summary'; lines: string[]; images: Array<{ url: string | null; label: string }>; omittedImages: number }
);

// ---------------------------------------------------------------------------
// Provider value readers. Missing or malformed scalars become null and render as 未提供.
// ---------------------------------------------------------------------------

type Rec = Record<string, unknown>;

function isRecord(value: unknown): value is Rec {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function num(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && /^-?\d+(?:\.\d+)?$/u.test(value.trim())) return Number(value.trim());
  return null;
}

function text(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function flag(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

/** Reads an optional list; absent/null stays null, any other non-array or non-object item is malformed provider data. */
function records(value: unknown, where: string): Rec[] | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) throw malformed(`${where} 不是列表`);
  return value.map((item, index) => {
    if (!isRecord(item)) throw malformed(`${where} 第 ${index + 1} 项不是对象`);
    return item;
  });
}

function record(value: unknown, where: string): Rec | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) throw malformed(`${where} 不是对象`);
  return value;
}

function malformed(detail: string): NteRenderError {
  return new NteRenderError('malformed_data', `异环数据格式异常：${detail}`);
}

const QUALITY: Record<string, NteQualityView> = {
  ITEM_QUALITY_ORANGE: { letter: 'S', rank: 4 },
  ITEM_QUALITY_PURPLE: { letter: 'A', rank: 3 },
  ITEM_QUALITY_BLUE: { letter: 'B', rank: 2 },
  ITEM_QUALITY_GREEN: { letter: 'C', rank: 1 },
  ITEM_QUALITY_WHITE: { letter: 'N', rank: 0 },
};

const ELEMENT: Record<string, string> = {
  CHARACTER_ELEMENT_TYPE_PSYCHE: '魂',
  CHARACTER_ELEMENT_TYPE_COSMOS: '光',
  CHARACTER_ELEMENT_TYPE_NATURE: '灵',
  CHARACTER_ELEMENT_TYPE_INCANTATION: '咒',
  CHARACTER_ELEMENT_TYPE_CHAOS: '暗',
  CHARACTER_ELEMENT_TYPE_LAKSHANA: '相',
};

function quality(value: unknown): NteQualityView | null {
  return typeof value === 'string' ? QUALITY[value] ?? null : null;
}

function stats(value: unknown, where: string): NteStatView[] | null {
  return records(value, where)?.map(item => ({
    name: text(item.name),
    value: text(item.value),
    iconUrl: nteAssetUrl('property', item.id),
  })) ?? null;
}

function paginate<T>(items: T[], page: number | undefined, size: number, unit: string): { slice: T[]; page: NtePageView } {
  const current = page ?? 1;
  if (!Number.isSafeInteger(current) || current < 1) throw new NteRenderError('invalid_option', '页码必须是正整数');
  const pages = Math.max(1, Math.ceil(items.length / size));
  if (current > pages) throw new NteRenderError('page_out_of_range', `页码超出范围：共 ${pages} 页`);
  return { slice: items.slice((current - 1) * size, current * size), page: { page: current, pages, total: items.length, unit } };
}

// ---------------------------------------------------------------------------
// Query view builders
// ---------------------------------------------------------------------------

const QUERY_TITLES: Record<NteQueryKind, string> = {
  home: '都市状态',
  characters: '角色档案',
  gacha: '抽卡统计',
  areas: '探索进度',
  achievements: '成就档案',
  houses: '房产档案',
  vehicles: '载具档案',
  'sign-calendar': '签到日历',
};

export function buildNteQueryView(result: NteQueryResult, options: NteQueryRenderOptions = {}): NteCardView {
  if (options.variant !== undefined && result.kind !== 'home') throw new NteRenderError('invalid_option', '只有状态查询支持选择卡片样式');
  if (options.selector !== undefined && result.kind !== 'characters') throw new NteRenderError('invalid_option', '该查询不支持指定对象');
  const base = { fetchedAt: result.fetchedAt };
  const identity = (data: Rec | null): NteIdentityView => ({
    nickname: result.role.nickname || MISSING,
    uid: result.role.uid,
    server: result.role.serverName || null,
    level: data ? num(data.lev) : null,
    avatarUrl: data && data.avatar !== 'None' ? nteAssetUrl('avatar', data.avatar) : null,
  });
  switch (result.kind) {
    case 'home': {
      const data = expectRecord(result.data, '主页');
      return options.variant === 'profile'
        ? { ...base, ...profileView(data), title: '都市身份', identity: identity(data) }
        : { ...base, ...statusView(data), title: QUERY_TITLES.home, identity: identity(data) };
    }
    case 'characters': {
      const list = expectList(result.data, '角色列表').map(characterDetail);
      if (options.selector !== undefined) {
        if (options.page !== undefined) throw new NteRenderError('invalid_option', '查看单个角色时不需要页码');
        const character = selectCharacter(list, options.selector);
        return { ...base, kind: 'character', title: character.name, subtitle: '角色面板', identity: identity(null), character };
      }
      const sorted = [...list].sort((a, b) => (b.quality?.rank ?? -1) - (a.quality?.rank ?? -1) || (b.level ?? -1) - (a.level ?? -1));
      const { slice, page } = paginate(sorted, options.page, PAGE_SIZE.roster, '个角色');
      return { ...base, kind: 'roster', title: QUERY_TITLES.characters, identity: identity(null), page, characters: slice };
    }
    case 'gacha': {
      const data = expectRecord(result.data, '抽卡统计');
      const pools = records(data.gachaDetails, '抽卡卡池') ?? [];
      const details = pools.flatMap((pool, index) => {
        const name = text(pool.tab) ?? `卡池 ${index + 1}`;
        return (records(pool.details, `${name} 明细`) ?? []).map(detail => gachaDetail(name, detail));
      }).sort((a, b) => (b.obtainedAt ?? -Infinity) - (a.obtainedAt ?? -Infinity));
      const { slice, page } = paginate(details, options.page, PAGE_SIZE.gacha, '条 S 级记录');
      return {
        ...base,
        kind: 'gacha',
        title: QUERY_TITLES.gacha,
        identity: identity(data),
        page,
        luckTitle: text(data.luckTitle),
        pools: pools.map((pool, index) => ({
          name: text(pool.tab) ?? `卡池 ${index + 1}`,
          drawCount: num(pool.drawCount),
          rareCount: num(pool.rareCount),
          average: typeof pool.average === 'string' && num(pool.average) !== null ? pool.average.trim() : num(pool.average)?.toString() ?? null,
          playerOver: typeof pool.playerOver === 'string' && /^\d+(?:\.\d+)?%$/u.test(pool.playerOver.trim()) ? pool.playerOver.trim() : null,
        })),
        details: slice,
      };
    }
    case 'areas': {
      const areas = expectList(result.data, '探索列表').map((area): NteAreaView => ({
        name: text(area.name) ?? MISSING,
        progress: num(area.progress),
        total: num(area.total),
        imageUrl: nteAssetUrl('area', area.id),
        details: records(area.detail, '探索子项')?.map(item => ({ name: text(item.name) ?? MISSING, progress: num(item.progress), total: num(item.total) })) ?? null,
      }));
      const { slice, page } = paginate(areas, options.page, PAGE_SIZE.areas, '个区域');
      return { ...base, kind: 'areas', title: QUERY_TITLES.areas, identity: identity(null), page, areas: slice };
    }
    case 'achievements': {
      const data = expectRecord(result.data, '成就');
      const categories = (records(data.detail, '成就分类') ?? []).map((item): NteProgressView => ({
        name: text(item.name) ?? MISSING,
        progress: num(item.progress),
        total: num(item.total),
        imageUrl: nteAssetUrl('achievement', item.id),
      }));
      const { slice, page } = paginate(categories, options.page, PAGE_SIZE.achievements, '个分类');
      return {
        ...base,
        kind: 'achievements',
        title: QUERY_TITLES.achievements,
        identity: identity(null),
        page,
        done: num(data.achievementCnt),
        total: num(data.total),
        medals: { gold: num(data.goldUmdCnt), silver: num(data.silverUmdCnt), bronze: num(data.bronzeUmdCnt) },
        categories: slice,
      };
    }
    case 'houses': {
      const raw = Array.isArray(result.data) ? result.data : records(expectRecord(result.data, '房产').detail, '房产列表');
      if (!raw) throw malformed('房产列表缺失');
      const houses = expectList(raw, '房产列表').map(houseView);
      const { slice, page } = paginate(houses, options.page, PAGE_SIZE.houses, '处房产');
      return {
        ...base,
        kind: 'houses',
        title: QUERY_TITLES.houses,
        identity: identity(null),
        page,
        houses: slice,
        ownedCount: houses.filter(house => house.owned === true).length,
        unknownCount: houses.filter(house => house.owned === null).length,
      };
    }
    case 'vehicles': {
      const data = expectRecord(result.data, '载具');
      const vehicles = (records(data.detail, '载具列表') ?? []).map(vehicleView);
      const { slice, page } = paginate(vehicles, options.page, PAGE_SIZE.vehicles, '辆载具');
      return {
        ...base,
        kind: 'vehicles',
        title: QUERY_TITLES.vehicles,
        identity: identity(null),
        page,
        owned: num(data.ownCnt),
        total: num(data.total),
        showName: text(data.showName),
        vehicles: slice,
      };
    }
    case 'sign-calendar': {
      const data = expectRecord(result.data, '签到日历');
      const state = record(data.state, '签到状态');
      if (!state) throw malformed('签到状态缺失');
      const rewards = records(data.rewards, '签到奖励');
      if (!rewards) throw malformed('签到奖励缺失');
      const days = num(state.days);
      const todaySigned = flag(state.todaySign);
      return {
        ...base,
        kind: 'sign',
        title: QUERY_TITLES['sign-calendar'],
        identity: identity(null),
        month: num(state.month),
        day: num(state.day),
        days,
        reSignCount: num(state.reSignCnt),
        todaySigned,
        rewards: rewards.map((reward, index): NteSignRewardView => ({
          day: index + 1,
          name: text(reward.name),
          count: num(reward.num),
          iconUrl: officialImage(reward.icon),
          state: days === null ? 'unknown' : index < days ? 'signed' : index === days && todaySigned === false ? 'today' : index === days && todaySigned === null ? 'unknown' : 'future',
        })),
      };
    }
    default:
      throw new NteRenderError('invalid_option', '不支持的异环查询类型');
  }
}

function expectRecord(data: NteQueryResult['data'], where: string): Rec {
  if (!isRecord(data)) throw malformed(`${where} 不是对象`);
  return data;
}

function expectList(data: unknown, where: string): Rec[] {
  const list = records(data, where);
  if (!list) throw malformed(`${where} 缺失`);
  return list;
}

function statusView(data: Rec) {
  return {
    kind: 'status' as const,
    pixel: { label: '本性像素', current: num(data.staminaValue), max: num(data.staminaMaxValue) },
    vitality: { label: '都市活力', current: num(data.citystaminaValue), max: num(data.citystaminaMaxValue) },
    // The official game-record page presents activity against 100 and weekly copies against 3.
    activity: { label: '今日活跃度', current: num(data.dayvalue), max: 100 },
    weekly: { label: '周本剩余', current: num(data.weekcopiesremainCnt), max: 3 },
  };
}

function profileView(data: Rec) {
  const achieve = record(data.achieveProgress, '成就总览');
  const realestate = record(data.realestate, '房产总览');
  const vehicle = record(data.vehicle, '载具总览');
  const collection = (label: string, value: Rec | null, kind: 'realestate' | 'vehicle'): NteCollectionView => ({
    label,
    owned: value ? num(value.ownCnt) : null,
    total: value ? num(value.total) : null,
    showName: value ? text(value.showName) : null,
    imageUrl: value ? nteAssetUrl(kind, value.showId) : null,
  });
  return {
    kind: 'profile' as const,
    worldLevel: num(data.worldlevel),
    tycoonLevel: num(data.tycoonLevel),
    loginDays: num(data.roleloginDays),
    characterCount: num(data.charidCnt),
    achievement: achieve ? { done: num(achieve.achievementCnt), total: num(achieve.total) } : null,
    areas: records(data.areaProgress, '探索总览')?.map(area => ({ name: text(area.name) ?? MISSING, progress: num(area.progress), total: num(area.total), imageUrl: nteAssetUrl('area', area.id) })) ?? null,
    collections: [collection('房产', realestate, 'realestate'), collection('载具', vehicle, 'vehicle')],
    characters: records(data.characters, '角色总览')?.map(characterSummary)
      .sort((a, b) => (b.quality?.rank ?? -1) - (a.quality?.rank ?? -1) || (b.level ?? -1) - (a.level ?? -1)) ?? null,
  };
}

function characterSummary(item: Rec): NteCharacterSummaryView {
  return {
    id: text(item.id),
    name: text(item.name) ?? MISSING,
    quality: quality(item.quality),
    level: num(item.alev),
    slev: num(item.slev),
    awakenLevel: num(item.awakenLev),
    element: typeof item.elementType === 'string' ? ELEMENT[item.elementType] ?? null : null,
    elementIconUrl: nteAssetUrl('element', item.elementType),
    groupIconUrl: nteAssetUrl('group', item.groupType),
    avatarUrl: nteAssetUrl('avatar', item.id),
  };
}

function characterDetail(item: Rec): NteCharacterDetailView {
  const effects = Array.isArray(item.awakenEffect) ? item.awakenEffect.filter((value): value is string => typeof value === 'string') : null;
  return {
    ...characterSummary(item),
    likeability: num(item.likeabilitylev),
    portraitUrl: nteAssetUrl('characterDetail', item.id),
    awakenEffects: effects ? Array.from({ length: 6 }, (_, index) => effects.includes(`Effect${index + 1}`)) : null,
    properties: stats(item.properties, '角色属性'),
    skills: skills(item.skills, '战技', 'skill'),
    citySkills: skills(item.citySkills, '城区技能', 'citySkill'),
    fork: forkView(item.fork),
    suit: suitView(item.suit),
  };
}

function skills(value: unknown, where: string, kind: 'skill' | 'citySkill'): NteSkillView[] | null {
  return records(value, where)?.map(skill => ({ name: text(skill.name), level: num(skill.level), maxLevel: num(skill.total), iconUrl: nteAssetUrl(kind, skill.id) })) ?? null;
}

function forkView(value: unknown): NteForkView | 'none' | null {
  const fork = record(value, '弧盘');
  if (!fork) return null;
  if (fork.id === '') return 'none';
  return {
    name: text(fork.name),
    quality: quality(fork.quality),
    level: num(fork.alev),
    breakthrough: num(fork.blev),
    slev: num(fork.slev),
    buffName: text(fork.buffName),
    buffText: buffText(fork.buffDes, fork.lbd),
    properties: stats(fork.properties, '弧盘属性'),
    iconUrl: nteAssetUrl('fork', fork.id),
  };
}

/** Fills `{N}` placeholders from the provider level table and strips the inline style markup. */
function buffText(template: unknown, table: unknown): string | null {
  if (typeof template !== 'string' || !template.trim()) return null;
  const values = Array.isArray(table) ? table : [];
  return template
    .replace(/\{(\d+)\}/gu, (_, index: string) => text(values[Number(index)]) ?? MISSING)
    .replace(/<[^>]*>/gu, '')
    .replace(/\\n|\r?\n/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim() || null;
}

function suitView(value: unknown): NteSuitView | 'none' | null {
  const suit = record(value, '空幕');
  if (!suit) return null;
  if (!text(suit.id)) return 'none';
  const core = records(suit.core, '空幕核心');
  const pie = records(suit.pie, '空幕驱动');
  const active = num(suit.suitActivateNum);
  // The official page lists the core drives followed by the activated pie drives.
  const drives = core === null && pie === null ? null : [...(core ?? []), ...(pie ?? []).slice(0, active ?? undefined)];
  return {
    name: text(suit.name),
    drives: drives?.map(drive => ({
      name: text(drive.name),
      level: num(drive.lev),
      iconUrl: nteAssetUrl('drive', drive.id),
      main: stats(drive.mainProperties, '驱动主属性'),
      subs: stats(drive.properties, '驱动副属性'),
    })) ?? null,
  };
}

function normalize(value: string): string {
  return value.normalize('NFKC').trim().toLowerCase();
}

function selectCharacter(list: NteCharacterDetailView[], selector: string): NteCharacterDetailView {
  const query = normalize(selector);
  if (!query) throw new NteRenderError('invalid_option', '请提供角色名称或角色 ID');
  const shown = selector.trim().slice(0, 32);
  const byId = list.filter(character => character.id !== null && normalize(character.id) === query);
  if (byId.length === 1) return byId[0];
  const byName = list.filter(character => normalize(character.name) === query);
  if (byName.length === 1) return byName[0];
  if (byName.length > 1 || byId.length > 1) {
    const candidates = [...byId, ...byName].map(character => `${character.name}（ID ${character.id ?? MISSING}）`);
    throw new NteRenderError('character_ambiguous', `「${shown}」匹配到多个角色：${[...new Set(candidates)].join('、')}，请使用角色 ID`);
  }
  const similar = list.filter(character => normalize(character.name).includes(query)).map(character => character.name).slice(0, 5);
  throw new NteRenderError('character_not_found', similar.length
    ? `当前角色中没有「${shown}」，相近的角色：${similar.join('、')}`
    : `当前角色中没有「${shown}」，可以先查看角色列表`);
}

function gachaDetail(pool: string, detail: Rec): NteGachaDetailView {
  const charId = text(detail.charid);
  const kind = charId === null ? 'unknown' : charId.startsWith('fork_') ? 'fork' : /^\d+$/u.test(charId) ? 'character' : 'unknown';
  const stamp = num(detail.timeStamp);
  return {
    pool,
    kind,
    charId,
    rareCount: num(detail.rareCount),
    obtainedAt: stamp !== null && stamp > 0 ? stamp : null,
    date: typeof detail.time === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(detail.time) ? detail.time : null,
    iconUrl: kind === 'fork' ? nteAssetUrl('fork', charId) : kind === 'character' ? nteAssetUrl('avatar', charId) : null,
  };
}

function houseView(item: Rec): NteHouseView {
  const furniture = records(item.fdetail, '异象家具');
  return {
    name: text(item.name) ?? MISSING,
    location: text(item.location),
    owned: flag(item.own),
    imageUrl: nteAssetUrl('realestate', item.id),
    residents: residents(item.chars),
    furniture: furniture && {
      owned: furniture.filter(entry => entry.own === true).length,
      total: furniture.length,
      unknown: furniture.filter(entry => typeof entry.own !== 'boolean').length,
      ownedNames: furniture.filter(entry => entry.own === true).map(entry => text(entry.name) ?? MISSING),
    },
  };
}

/** `chars` is a JSON-encoded list of resident character IDs, e.g. "[1019]"; an empty string means nobody lives there. */
function residents(value: unknown): NteHouseView['residents'] {
  if (value === '') return [];
  if (typeof value !== 'string') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw malformed('房产入住角色不是有效列表');
  }
  if (!Array.isArray(parsed)) throw malformed('房产入住角色不是有效列表');
  return parsed.map(id => ({ avatarUrl: nteAssetUrl('avatar', id) }));
}

function vehicleView(item: Rec): NteVehicleView {
  return {
    name: text(item.name) ?? MISSING,
    owned: flag(item.own),
    imageUrl: nteAssetUrl('vehicle', item.id),
    base: records(item.base, '载具基础属性')?.map(stat => ({ name: text(stat.name), value: text(stat.value), iconUrl: null })) ?? null,
    advanced: records(item.advanced, '载具进阶属性')?.map(stat => ({
      name: text(stat.name),
      value: num(stat.value),
      max: num(stat.max),
      valueText: text(stat.value),
      maxText: text(stat.max),
    })) ?? null,
    modelCount: records(item.models, '载具外观')?.length ?? null,
  };
}

function officialImage(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null;
  try {
    return parseNteImageUrl(value).href;
  } catch {
    return null;
  }
}

export function buildNteMenuView(items: Array<{ command: string; description: string }>): NteCardView {
  return { kind: 'menu', title: '异环', subtitle: '发送下列指令使用', items: items.map(item => ({ command: String(item.command), description: String(item.description) })) };
}

export function buildNteSummaryView(title: string, lines: string[], options: { images?: string[]; subtitle?: string } = {}): NteCardView {
  const images = options.images ?? [];
  const visible: string[] = [];
  let remaining = 6000;
  for (const line of lines) {
    if (remaining <= 0 || visible.length >= 32) { visible.push('更多内容请查看来源或指定条目查询。'); break; }
    const text = String(line);
    const limit = Math.min(1800, remaining);
    visible.push(text.length > limit ? `${text.slice(0, limit)}\n…内容节选` : text);
    remaining -= Math.min(text.length, limit);
  }
  return {
    kind: 'summary',
    title: title.slice(0, 200),
    ...(options.subtitle ? { subtitle: options.subtitle } : {}),
    lines: visible,
    images: images.slice(0, SUMMARY_IMAGE_LIMIT).map((url, index) => ({ url: officialImage(url), label: `图片 ${index + 1}` })),
    omittedImages: Math.max(0, images.length - SUMMARY_IMAGE_LIMIT),
  };
}

// ---------------------------------------------------------------------------
// Assets referenced by a view
// ---------------------------------------------------------------------------

export function collectNteCardAssets(view: NteCardView): string[] {
  const urls: Array<string | null | undefined> = [view.identity?.avatarUrl];
  const summary = (character: NteCharacterSummaryView) => urls.push(character.avatarUrl, character.elementIconUrl, character.groupIconUrl);
  switch (view.kind) {
    case 'profile':
      view.areas?.forEach(area => urls.push(area.imageUrl));
      view.collections.forEach(item => urls.push(item.imageUrl));
      view.characters?.slice(0, PROFILE_AVATARS).forEach(character => urls.push(character.avatarUrl));
      break;
    case 'roster':
      view.characters.forEach(summary);
      break;
    case 'character': {
      const character = view.character;
      summary(character);
      urls.push(character.portraitUrl);
      character.properties?.forEach(stat => urls.push(stat.iconUrl));
      character.skills?.forEach(skill => urls.push(skill.iconUrl));
      character.citySkills?.forEach(skill => urls.push(skill.iconUrl));
      if (character.fork && character.fork !== 'none') {
        urls.push(character.fork.iconUrl);
        character.fork.properties?.forEach(stat => urls.push(stat.iconUrl));
      }
      if (character.suit && character.suit !== 'none') character.suit.drives?.forEach(drive => urls.push(drive.iconUrl, ...(drive.main ?? []).map(stat => stat.iconUrl)));
      break;
    }
    case 'gacha':
      view.details.forEach(detail => urls.push(detail.iconUrl));
      break;
    case 'areas':
      view.areas.forEach(area => urls.push(area.imageUrl));
      break;
    case 'achievements':
      view.categories.forEach(category => urls.push(category.imageUrl));
      break;
    case 'houses':
      view.houses.forEach(house => urls.push(house.imageUrl, ...(house.residents ?? []).map(resident => resident.avatarUrl)));
      break;
    case 'vehicles':
      view.vehicles.forEach(vehicle => urls.push(vehicle.imageUrl));
      break;
    case 'sign':
      view.rewards.forEach(reward => urls.push(reward.iconUrl));
      break;
    case 'summary':
      view.images.forEach(image => urls.push(image.url));
      break;
    case 'status':
    case 'menu':
      break;
  }
  return [...new Set(urls.filter((url): url is string => typeof url === 'string'))];
}

const PROFILE_AVATARS = 10;

// ---------------------------------------------------------------------------
// Context text: the same public semantics as the card, nothing more.
// ---------------------------------------------------------------------------

export function nteCardContext(view: NteCardView): string {
  const lines: string[] = [view.subtitle ? `异环${view.title}（${view.subtitle}）` : `异环${view.title}`];
  if (view.identity) lines.push(`角色：${identityLine(view.identity)}`);
  switch (view.kind) {
    case 'status':
      lines.push(...[view.pixel, view.vitality, view.activity, view.weekly].map(meter => `${meter.label}：${ratio(meter.current, meter.max)}`));
      break;
    case 'profile':
      lines.push(`世界等级：${fmt(view.worldLevel)}；大亨等级：${fmt(view.tycoonLevel)}；活跃天数：${fmt(view.loginDays)}；已获得角色：${fmt(view.characterCount)}`);
      lines.push(`成就：${view.achievement ? ratio(view.achievement.done, view.achievement.total) : MISSING}`);
      lines.push(`探索：${view.areas === null ? MISSING : view.areas.length ? view.areas.map(area => `${area.name} ${ratio(area.progress, area.total)}`).join('；') : '无区域'}`);
      lines.push(...view.collections.map(item => `${item.label}：${ratio(item.owned, item.total)}${item.showName ? `，展示 ${item.showName}` : ''}`));
      if (view.characters?.length) lines.push(`角色：${view.characters.slice(0, PROFILE_AVATARS).map(character => character.name).join('、')}${view.characters.length > PROFILE_AVATARS ? ` 等 ${view.characters.length} 位` : ''}`);
      break;
    case 'roster':
      lines.push(...(view.characters.length ? view.characters.map(characterLine) : ['暂无角色数据']));
      break;
    case 'character': {
      const character = view.character;
      lines.push(characterLine(character), `羁遇：${fmt(character.likeability)}；觉醒效果：${character.awakenEffects ? `${character.awakenEffects.filter(Boolean).length}/6 已激活` : MISSING}`);
      lines.push(`属性：${statList(character.properties)}`);
      lines.push(`战技：${skillList(character.skills)}`);
      lines.push(`城区技能：${skillList(character.citySkills)}`);
      lines.push(`弧盘：${forkLine(character.fork)}`);
      lines.push(`空幕：${suitLine(character.suit)}`);
      break;
    }
    case 'gacha':
      if (view.luckTitle) lines.push(`评价：${view.luckTitle}`);
      lines.push(...view.pools.map(pool => `${pool.name}：总抽数 ${fmt(pool.drawCount)}，S 级 ${fmt(pool.rareCount)}，平均 ${pool.average ?? MISSING} 抽${pool.playerOver ? `，超过 ${pool.playerOver} 玩家` : ''}`));
      lines.push(view.details.length ? 'S 级记录：' : '暂无 S 级记录');
      lines.push(...view.details.map(detail => `${detail.pool} ${gachaLabel(detail)}：第 ${fmt(detail.rareCount)} 抽，${detail.obtainedAt !== null ? formatTime(detail.obtainedAt) : detail.date ?? MISSING}`));
      break;
    case 'areas':
      lines.push(...view.areas.map(area => `${area.name}：${ratio(area.progress, area.total)}${area.details?.length ? `（${area.details.map(item => `${item.name} ${ratio(item.progress, item.total)}`).join('，')}）` : ''}`));
      break;
    case 'achievements':
      lines.push(`总成就：${ratio(view.done, view.total)}；金 ${fmt(view.medals.gold)}，银 ${fmt(view.medals.silver)}，铜 ${fmt(view.medals.bronze)}`);
      lines.push(...view.categories.map(category => `${category.name}：${ratio(category.progress, category.total)}`));
      break;
    case 'houses':
      lines.push(`已拥有：${view.ownedCount}/${view.page?.total ?? view.houses.length}${view.unknownCount ? `（${view.unknownCount} 处拥有状态未提供）` : ''}`);
      lines.push(...view.houses.map(house => `${house.name}${house.location ? `（${house.location}）` : ''}：${ownedLabel(house.owned)}；入住角色 ${house.residents ? `${house.residents.length} 位` : MISSING}；异象家具 ${house.furniture ? `${house.furniture.owned}/${house.furniture.total}` : MISSING}`));
      break;
    case 'vehicles':
      lines.push(`已拥有：${ratio(view.owned, view.total)}${view.showName ? `；展示 ${view.showName}` : ''}`);
      lines.push(...view.vehicles.map(vehicle => `${vehicle.name}：${ownedLabel(vehicle.owned)}；${vehicle.base?.length ? vehicle.base.map(stat => `${stat.name ?? MISSING} ${stat.value ?? MISSING}`).join('，') : `基础属性 ${vehicle.base ? '无' : MISSING}`}${vehicle.advanced?.length ? `；${vehicle.advanced.map(stat => `${stat.name ?? MISSING} ${stat.valueText ?? MISSING}/${stat.maxText ?? MISSING}`).join('，')}` : ''}`));
      break;
    case 'sign':
      lines.push(`${view.month === null ? '本月' : `${view.month} 月`}累计签到：${fmt(view.days)} 天；今日：${view.todaySigned === null ? MISSING : view.todaySigned ? '已签到' : '未签到'}；可补签：${fmt(view.reSignCount)} 次`);
      lines.push(...view.rewards.map(reward => `第 ${reward.day} 天 ${reward.name ?? MISSING} ×${fmt(reward.count)}（${SIGN_STATE_LABEL[reward.state]}）`));
      break;
    case 'menu':
      lines.push(...view.items.map(item => `${item.command}：${item.description}`));
      break;
    case 'summary':
      lines.push(...view.lines);
      if (view.images.length) lines.push(`附图 ${view.images.length + view.omittedImages} 张${view.omittedImages ? `，卡片展示前 ${view.images.length} 张` : ''}`);
      break;
  }
  if (view.page) lines.push(`第 ${view.page.page}/${view.page.pages} 页，共 ${view.page.total} ${view.page.unit}`);
  if (view.fetchedAt !== undefined) lines.push(`获取时间：${formatTime(view.fetchedAt)}`);
  return lines.join('\n');
}

const SIGN_STATE_LABEL: Record<NteSignRewardView['state'], string> = { signed: '已签', today: '今日可签', future: '未到', unknown: '状态未提供' };

function identityLine(identity: NteIdentityView): string {
  return [identity.nickname, `UID ${identity.uid}`, identity.server, identity.level === null ? null : `Lv.${identity.level}`].filter(Boolean).join(' · ');
}

function characterLine(character: NteCharacterSummaryView): string {
  return `${character.name}：${character.quality?.letter ?? '品质未提供'} 级${character.element ? `·${character.element}` : ''}，等级 ${fmt(character.level)}，觉醒 ${fmt(character.awakenLevel)}，混频 ${fmt(character.slev)}`;
}

function statList(list: NteStatView[] | null): string {
  if (list === null) return MISSING;
  if (!list.length) return '无';
  return list.map(stat => `${stat.name ?? MISSING} ${stat.value ?? MISSING}`).join('，');
}

function skillList(list: NteSkillView[] | null): string {
  if (list === null) return MISSING;
  if (!list.length) return '无';
  return list.map(skill => `${skill.name ?? MISSING} ${skillLevel(skill)}`).join('，');
}

function skillLevel(skill: NteSkillView): string {
  if (skill.level === null) return `Lv.${MISSING}`;
  return skill.maxLevel === null ? `Lv.${skill.level}` : `Lv.${skill.level}/${skill.maxLevel}`;
}

function forkLine(fork: NteCharacterDetailView['fork']): string {
  if (fork === null) return MISSING;
  if (fork === 'none') return '未装备';
  return `${fork.name ?? MISSING}（${fork.quality?.letter ?? '品质未提供'} 级），等级 ${fmt(fork.level)}，突破 ${fmt(fork.breakthrough)}，混频 ${fmt(fork.slev)}；属性 ${statList(fork.properties)}${fork.buffName ? `；${fork.buffName}${fork.buffText ? `：${fork.buffText}` : ''}` : ''}`;
}

function suitLine(suit: NteCharacterDetailView['suit']): string {
  if (suit === null) return MISSING;
  if (suit === 'none') return '未装配';
  const drives = suit.drives === null ? `驱动块${MISSING}` : suit.drives.length
    ? suit.drives.map(drive => `${drive.name ?? MISSING} Lv.${fmt(drive.level)}（主 ${statList(drive.main)}；副 ${statList(drive.subs)}）`).join('；')
    : '无驱动块';
  return `${suit.name ?? MISSING}；${drives}`;
}

function gachaLabel(detail: NteGachaDetailView): string {
  if (detail.kind === 'fork') return `S 级弧盘（${detail.charId}）`;
  if (detail.kind === 'character') {
    const character = NTE_CHARACTER_GROWTH.characters.find(item => item.id === detail.charId);
    return character ? `S · ${character.name}` : `S 级角色 ID ${detail.charId}`;
  }
  return 'S 级（对象未提供）';
}

function ownedLabel(owned: boolean | null): string {
  return owned === null ? `拥有状态${MISSING}` : owned ? '已拥有' : '未拥有';
}

function fmt(value: number | null): string {
  return value === null ? MISSING : String(value);
}

function ratio(current: number | null, max: number | null): string {
  if (current === null && max === null) return MISSING;
  return `${fmt(current)}/${fmt(max)}`;
}

function percent(current: number | null, max: number | null): number | null {
  if (current === null || max === null || max <= 0) return null;
  return Math.max(0, Math.min(100, Math.floor((current / max) * 100)));
}

const TIME_FORMAT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function formatTime(ms: number): string {
  if (!Number.isFinite(ms)) return MISSING;
  const parts = TIME_FORMAT.formatToParts(new Date(ms));
  const part = (type: string) => parts.find(item => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}`;
}

// ---------------------------------------------------------------------------
// HTML
// ---------------------------------------------------------------------------

export type NteAssetMap = ReadonlyMap<string, string | null>;

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const e = escapeHtml;

/** Embeds a verified data URI, or a neutral region carrying the object's own name when the official asset is unavailable. */
function asset(assets: NteAssetMap, url: string | null, label: string, className: string): string {
  const data = url ? assets.get(url) : null;
  if (data && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/u.test(data)) return `<img class="${className}" src="${e(data)}" alt="${e(label)}">`;
  return `<span class="${className} asset-missing" role="img" aria-label="${e(`${label}（图片不可用）`)}"><span>${e(label)}</span></span>`;
}

function value(n: number | null, className = 'num'): string {
  return n === null ? `<span class="missing">${MISSING}</span>` : `<span class="${className}">${e(n)}</span>`;
}

function textValue(s: string | null): string {
  return s === null ? `<span class="missing">${MISSING}</span>` : e(s);
}

function bar(current: number | null, max: number | null, tone = 'lime'): string {
  const pct = percent(current, max);
  if (pct === null) return '<div class="bar bar-unknown" aria-hidden="true"><i></i></div>';
  return `<div class="bar bar-${tone}" aria-hidden="true"><i style="width:${pct}%"></i></div>`;
}

function ratioHtml(current: number | null, max: number | null): string {
  return `${value(current)}<span class="slash">/</span>${value(max, 'num dim')}`;
}

export function renderNteCardHtml(view: NteCardView, assets: NteAssetMap = new Map()): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>${e(view.kind === 'menu' ? '异环功能' : `异环 · ${view.title}`)}</title>
<style>${CARD_CSS}</style>
</head>
<body>
<main id="nte-card" class="card kind-${view.kind}">
  ${masthead(view, assets)}
  <section class="sheet">${body(view, assets)}</section>
  ${footer(view)}
</main>
</body>
</html>`;
}

function masthead(view: NteCardView, assets: NteAssetMap): string {
  const identity = view.identity;
  return `<header class="mast">
    <div class="stripe" aria-hidden="true"></div>
    <div class="mast-row">
      <div class="mast-title">
        <div class="eyebrow"><span class="dot"></span>NTE · 异环都市档案</div>
        <h1>${e(view.title)}</h1>
        ${view.subtitle ? `<div class="subtitle">${e(view.subtitle)}</div>` : ''}
      </div>
      ${identity ? `<div class="ident">
        ${identity.avatarUrl ? asset(assets, identity.avatarUrl, identity.nickname, 'ident-avatar') : ''}
        <div class="ident-text">
          <div class="ident-name">${e(identity.nickname)}</div>
          <div class="ident-meta"><span class="chip">UID ${e(identity.uid)}</span>${identity.server ? `<span class="chip">${e(identity.server)}</span>` : ''}${identity.level === null ? '' : `<span class="chip lime">Lv.${e(identity.level)}</span>`}</div>
        </div>
      </div>` : ''}
    </div>
  </header>`;
}

function footer(view: NteCardView): string {
  const parts = [
    view.fetchedAt === undefined ? null : `获取于 ${formatTime(view.fetchedAt)}`,
    view.page ? `第 ${view.page.page} / ${view.page.pages} 页 · 共 ${view.page.total} ${view.page.unit}` : null,
  ].filter((part): part is string => part !== null);
  return `<footer class="foot"><span>${parts.map(e).join('<i class="sep"></i>')}</span><span class="foot-mark">CITY DOSSIER</span></footer>`;
}

function body(view: NteCardView, assets: NteAssetMap): string {
  switch (view.kind) {
    case 'status': return statusBody(view);
    case 'profile': return profileBody(view, assets);
    case 'roster': return rosterBody(view.characters, assets);
    case 'character': return characterBody(view.character, assets);
    case 'gacha': return gachaBody(view, assets);
    case 'areas': return areasBody(view.areas, assets);
    case 'achievements': return achievementsBody(view, assets);
    case 'houses': return housesBody(view, assets);
    case 'vehicles': return vehiclesBody(view, assets);
    case 'sign': return signBody(view, assets);
    case 'menu': return menuBody(view.items);
    case 'summary': return summaryBody(view, assets);
  }
}

function panel(label: string, content: string, className = ''): string {
  return `<section class="panel ${className}"><div class="panel-tab">${e(label)}</div><div class="panel-body">${content}</div></section>`;
}

function empty(message: string): string {
  return `<div class="empty">${e(message)}</div>`;
}

function statusBody(view: Extract<NteCardView, { kind: 'status' }>): string {
  const gauge = (meter: NteMeterView, tone: string, code: string) => `<div class="gauge gauge-${tone}">
    <div class="gauge-head"><span class="gauge-code">${code}</span><span class="gauge-label">${e(meter.label)}</span></div>
    <div class="gauge-value">${ratioHtml(meter.current, meter.max)}</div>
    ${bar(meter.current, meter.max, tone)}
    ${percent(meter.current, meter.max) === null ? `<div class="gauge-note">${meter.max === null ? '上限未提供' : '当前值未提供'}</div>` : `<div class="gauge-note">${percent(meter.current, meter.max)}%</div>`}
  </div>`;
  const tile = (meter: NteMeterView) => `<div class="tile"><div class="tile-label">${e(meter.label)}</div><div class="tile-value">${ratioHtml(meter.current, meter.max)}</div>${bar(meter.current, meter.max, 'ink')}</div>`;
  return `<div class="gauges">${gauge(view.pixel, 'lime', 'P-01')}${gauge(view.vitality, 'amber', 'V-02')}</div>
    <div class="tiles">${tile(view.activity)}${tile(view.weekly)}</div>`;
}

function profileBody(view: Extract<NteCardView, { kind: 'profile' }>, assets: NteAssetMap): string {
  const facts: Array<[string, string]> = [
    ['世界等级', value(view.worldLevel)],
    ['大亨等级', value(view.tycoonLevel)],
    ['活跃天数', value(view.loginDays)],
    ['已获得角色', value(view.characterCount)],
    ['成就', view.achievement ? ratioHtml(view.achievement.done, view.achievement.total) : `<span class="missing">${MISSING}</span>`],
  ];
  const areas = view.areas === null ? empty(`探索进度${MISSING}`) : view.areas.length ? `<div class="mini-areas">${view.areas.map(area => `<div class="mini-area">
      ${asset(assets, area.imageUrl, area.name, 'mini-area-img')}
      <div class="mini-area-text"><b>${e(area.name)}</b><span>${ratioHtml(area.progress, area.total)}</span></div>
      ${bar(area.progress, area.total)}
    </div>`).join('')}</div>` : empty('暂无探索区域');
  const collections = view.collections.map(item => `<div class="collect">
      ${asset(assets, item.imageUrl, item.showName ?? item.label, 'collect-img')}
      <div class="collect-text"><span class="collect-label">${e(item.label)}</span><b>${ratioHtml(item.owned, item.total)}</b>${item.showName ? `<span class="collect-show">展示：${e(item.showName)}</span>` : ''}</div>
    </div>`).join('');
  const characters = view.characters?.length ? `<div class="avatars">${view.characters.slice(0, PROFILE_AVATARS).map(character => asset(assets, character.avatarUrl, character.name, `avatar-sm q-${character.quality?.letter ?? 'x'}`)).join('')}${view.characters.length > PROFILE_AVATARS ? `<span class="more">+${view.characters.length - PROFILE_AVATARS}</span>` : ''}</div>` : '';
  return `<div class="facts">${facts.map(([label, html]) => `<div class="fact"><span>${label}</span><b>${html}</b></div>`).join('')}</div>
    ${characters ? panel('ROSTER · 角色', characters) : ''}
    ${panel('DISTRICTS · 探索', areas)}
    ${panel('ASSETS · 收藏', `<div class="collects">${collections}</div>`)}`;
}

function qualityBadge(q: NteQualityView | null): string {
  return q ? `<span class="q-badge q-${q.letter}">${q.letter}</span>` : '<span class="q-badge q-x">?</span>';
}

function rosterBody(characters: NteCharacterSummaryView[], assets: NteAssetMap): string {
  if (!characters.length) return empty('暂无角色数据');
  return `<div class="roster">${characters.map(character => `<article class="r-card q-${character.quality?.letter ?? 'x'}">
      <div class="r-art">${asset(assets, character.avatarUrl, character.name, 'r-avatar')}${qualityBadge(character.quality)}</div>
      <div class="r-name">${e(character.name)}</div>
      <div class="r-tags">${character.elementIconUrl ? asset(assets, character.elementIconUrl, character.element ?? '属性', 'icon-xs') : ''}${character.element ? `<span>${e(character.element)}</span>` : ''}${character.groupIconUrl ? asset(assets, character.groupIconUrl, '阵营', 'icon-xs') : ''}</div>
      <dl class="r-stats"><div><dt>等级</dt><dd>${value(character.level)}</dd></div><div><dt>觉醒</dt><dd>${value(character.awakenLevel)}</dd></div><div><dt>混频</dt><dd>${value(character.slev)}</dd></div></dl>
    </article>`).join('')}</div>`;
}

function statGrid(list: NteStatView[] | null, emptyLabel: string, assets: NteAssetMap): string {
  if (list === null) return empty(`${emptyLabel}${MISSING}`);
  if (!list.length) return empty(`无${emptyLabel}`);
  return `<div class="stats">${list.map(stat => `<div class="stat">${asset(assets, stat.iconUrl, stat.name ?? '属性', 'icon-xs')}<span class="stat-name">${textValue(stat.name)}</span><span class="stat-value">${textValue(stat.value)}</span></div>`).join('')}</div>`;
}

function skillRow(list: NteSkillView[] | null, label: string, assets: NteAssetMap): string {
  if (list === null) return empty(`${label}${MISSING}`);
  if (!list.length) return empty(`无${label}`);
  return `<div class="skills">${list.map(skill => `<div class="skill">${asset(assets, skill.iconUrl, skill.name ?? label, 'skill-icon')}<span class="skill-name">${textValue(skill.name)}</span><span class="skill-lv">${e(skillLevel(skill))}</span></div>`).join('')}</div>`;
}

function characterBody(character: NteCharacterDetailView, assets: NteAssetMap): string {
  const pips = character.awakenEffects
    ? `<div class="pips" aria-label="觉醒效果 ${character.awakenEffects.filter(Boolean).length}/6">${character.awakenEffects.map((on, index) => `<i class="${on ? 'on' : ''}">${index + 1}</i>`).join('')}</div>`
    : `<div class="pips-missing">觉醒效果${MISSING}</div>`;
  const fork = character.fork === null ? empty(`弧盘${MISSING}`) : character.fork === 'none' ? empty('未装备弧盘') : `<div class="fork">
      ${asset(assets, character.fork.iconUrl, character.fork.name ?? '弧盘', 'fork-icon')}
      <div class="fork-main">
        <div class="fork-title">${qualityBadge(character.fork.quality)}<b>${textValue(character.fork.name)}</b></div>
        <div class="fork-levels"><span>等级 ${value(character.fork.level)}</span><span>突破 ${value(character.fork.breakthrough)}</span><span>混频 ${value(character.fork.slev)}</span></div>
        ${character.fork.buffName ? `<div class="fork-buff"><b>${e(character.fork.buffName)}</b>${character.fork.buffText ? `<p>${e(character.fork.buffText)}</p>` : ''}</div>` : ''}
      </div>
    </div>${statGrid(character.fork.properties, '弧盘属性', assets)}`;
  const suit = character.suit === null ? empty(`空幕${MISSING}`) : character.suit === 'none' ? empty('未装配空幕') : `<div class="suit-name">${textValue(character.suit.name)}</div>${character.suit.drives === null ? empty(`驱动块${MISSING}`) : character.suit.drives.length ? `<div class="drives">${character.suit.drives.map(drive => `<div class="drive">
      <div class="drive-head">${asset(assets, drive.iconUrl, drive.name ?? '驱动块', 'drive-icon')}<div><b>${textValue(drive.name)}</b><span>Lv.${value(drive.level)}</span></div></div>
      <div class="drive-main">${drive.main === null ? `<span class="missing">主属性${MISSING}</span>` : drive.main.map(stat => `<span>${textValue(stat.name)} <b>${textValue(stat.value)}</b></span>`).join('')}</div>
      <div class="drive-subs">${drive.subs === null ? `<span class="missing">副属性${MISSING}</span>` : drive.subs.map(stat => `<span>${textValue(stat.name)} <b>${textValue(stat.value)}</b></span>`).join('')}</div>
    </div>`).join('')}</div>` : empty('无驱动块')}`;
  return `<div class="hero q-${character.quality?.letter ?? 'x'}">
      <div class="hero-art">${asset(assets, character.portraitUrl, character.name, 'portrait')}</div>
      <div class="hero-info">
        <div class="hero-name">${qualityBadge(character.quality)}<h2>${e(character.name)}</h2></div>
        <div class="hero-tags">${asset(assets, character.elementIconUrl, character.element ?? '属性', 'icon-sm')}${character.element ? `<span class="chip">${e(character.element)}</span>` : ''}${asset(assets, character.groupIconUrl, '阵营', 'icon-sm')}</div>
        <dl class="hero-levels">
          <div><dt>等级</dt><dd>${value(character.level)}</dd></div>
          <div><dt>觉醒</dt><dd>${value(character.awakenLevel)}</dd></div>
          <div><dt>混频</dt><dd>${value(character.slev)}</dd></div>
          <div><dt>羁遇</dt><dd>${value(character.likeability)}</dd></div>
        </dl>
        ${pips}
        ${statGrid(character.properties, '角色属性', assets)}
      </div>
    </div>
    ${panel('SKILLS · 战技', skillRow(character.skills, '战技', assets))}
    ${panel('CITY · 城区技能', skillRow(character.citySkills, '城区技能', assets))}
    ${panel('FORK · 弧盘', fork)}
    ${panel('SUIT · 空幕', suit)}`;
}

function gachaBody(view: Extract<NteCardView, { kind: 'gacha' }>, assets: NteAssetMap): string {
  const pools = view.pools.length ? `<div class="pools">${view.pools.map(pool => `<div class="pool">
      <div class="pool-name">${e(pool.name)}</div>
      <div class="pool-big">${value(pool.drawCount)}<small>抽</small></div>
      <div class="pool-row"><span>S 级</span><b>${value(pool.rareCount)}</b></div>
      <div class="pool-row"><span>平均</span><b>${pool.average === null ? `<span class="missing">${MISSING}</span>` : `${e(pool.average)} 抽`}</b></div>
      ${pool.playerOver ? `<div class="pool-row"><span>超过玩家</span><b>${e(pool.playerOver)}</b></div>` : ''}
    </div>`).join('')}</div>` : empty('暂无卡池统计');
  const timeline = view.details.length ? `<ol class="timeline">${view.details.map(detail => `<li>
      ${asset(assets, detail.iconUrl, detail.kind === 'fork' ? 'S 级弧盘' : 'S 级角色', 'tl-icon')}
      <div class="tl-text"><b>${e(gachaLabel(detail).replace(/（.*）$/u, ''))}</b><span>${e(detail.pool)}</span></div>
      <div class="tl-count">第 ${value(detail.rareCount)} 抽</div>
      <div class="tl-time">${e(detail.obtainedAt !== null ? formatTime(detail.obtainedAt) : detail.date ?? MISSING)}</div>
    </li>`).join('')}</ol>` : empty('暂无 S 级记录');
  return `${view.luckTitle ? `<div class="stamp">${e(view.luckTitle)}</div>` : ''}
    ${pools}
    ${panel('S-RANK LOG · S 级记录', timeline)}
    <p class="note">统计范围与平均值以塔吉多接口返回为准；接口不提供当前垫抽数。</p>`;
}

function areasBody(areas: NteAreaView[], assets: NteAssetMap): string {
  if (!areas.length) return empty('暂无探索区域');
  return `<div class="areas">${areas.map(area => `<article class="area">
      <div class="area-art">${asset(assets, area.imageUrl, area.name, 'area-img')}<div class="area-overlay"><b>${e(area.name)}</b><span>${ratioHtml(area.progress, area.total)}</span></div></div>
      ${bar(area.progress, area.total)}
      ${area.details === null ? empty(`子项${MISSING}`) : area.details.length ? `<ul class="area-details">${area.details.map(item => `<li><span>${e(item.name)}</span><b>${ratioHtml(item.progress, item.total)}</b></li>`).join('')}</ul>` : ''}
    </article>`).join('')}</div>`;
}

function achievementsBody(view: Extract<NteCardView, { kind: 'achievements' }>, assets: NteAssetMap): string {
  return `<div class="ach-head">
      <div class="ach-total"><span>已达成</span><b>${ratioHtml(view.done, view.total)}</b>${bar(view.done, view.total)}</div>
      <div class="medals"><div class="medal gold"><i></i><span>金</span>${value(view.medals.gold)}</div><div class="medal silver"><i></i><span>银</span>${value(view.medals.silver)}</div><div class="medal bronze"><i></i><span>铜</span>${value(view.medals.bronze)}</div></div>
    </div>
    ${view.categories.length ? `<div class="cats">${view.categories.map(category => `<div class="cat">${asset(assets, category.imageUrl, category.name, 'cat-icon')}<div class="cat-text"><b>${e(category.name)}</b><span>${ratioHtml(category.progress, category.total)}</span>${bar(category.progress, category.total)}</div></div>`).join('')}</div>` : empty('暂无成就分类')}`;
}

function ownedBadge(owned: boolean | null): string {
  return owned === null ? `<span class="own own-unknown">拥有状态${MISSING}</span>` : owned ? '<span class="own own-yes">已拥有</span>' : '<span class="own own-no">未拥有</span>';
}

function housesBody(view: Extract<NteCardView, { kind: 'houses' }>, assets: NteAssetMap): string {
  const summary = `<div class="count-line">已拥有 <b>${view.ownedCount}</b> / ${view.page?.total ?? view.houses.length} 处${view.unknownCount ? `<span class="missing">（${view.unknownCount} 处拥有状态${MISSING}）</span>` : ''}</div>`;
  if (!view.houses.length) return summary + empty('暂无房产数据');
  return `${summary}<div class="houses">${view.houses.map(house => `<article class="house${house.owned === false ? ' is-locked' : ''}">
      ${asset(assets, house.imageUrl, house.name, 'house-img')}
      <div class="house-info">
        <div class="house-title"><b>${e(house.name)}</b>${ownedBadge(house.owned)}</div>
        ${house.location ? `<div class="house-loc">${e(house.location)}</div>` : ''}
        <div class="house-row"><span>入住角色</span>${house.residents === null ? `<span class="missing">${MISSING}</span>` : house.residents.length ? `<span class="avatars">${house.residents.map(resident => asset(assets, resident.avatarUrl, '入住角色', 'avatar-xs')).join('')}</span>` : '<span class="dim">无</span>'}</div>
        <div class="house-row"><span>异象家具</span>${house.furniture === null ? `<span class="missing">${MISSING}</span>` : `<b>${house.furniture.owned}/${house.furniture.total}</b>${house.furniture.unknown ? `<span class="missing">（${house.furniture.unknown} 件状态${MISSING}）</span>` : ''}`}</div>
        ${house.furniture?.ownedNames.length ? `<div class="furn">${house.furniture.ownedNames.slice(0, 8).map(name => `<span>${e(name)}</span>`).join('')}${house.furniture.ownedNames.length > 8 ? `<span class="dim">等 ${house.furniture.ownedNames.length} 件</span>` : ''}</div>` : ''}
      </div>
    </article>`).join('')}</div>`;
}

function vehiclesBody(view: Extract<NteCardView, { kind: 'vehicles' }>, assets: NteAssetMap): string {
  const summary = `<div class="count-line">已拥有 <b>${ratioHtml(view.owned, view.total)}</b>${view.showName ? `<span class="dim">展示：${e(view.showName)}</span>` : ''}</div>`;
  if (!view.vehicles.length) return summary + empty('暂无载具数据');
  return `${summary}<div class="vehicles">${view.vehicles.map(vehicle => `<article class="vehicle${vehicle.owned === false ? ' is-locked' : ''}">
      ${asset(assets, vehicle.imageUrl, vehicle.name, 'vehicle-img')}
      <div class="vehicle-title"><b>${e(vehicle.name)}</b>${ownedBadge(vehicle.owned)}</div>
      ${vehicle.base === null ? `<div class="missing small">基础属性${MISSING}</div>` : vehicle.base.length ? `<div class="v-base">${vehicle.base.map(stat => `<span>${textValue(stat.name)}<b>${textValue(stat.value)}</b></span>`).join('')}</div>` : ''}
      ${vehicle.advanced?.length ? `<div class="v-adv">${vehicle.advanced.map(stat => `<div><span>${textValue(stat.name)}</span><b>${textValue(stat.valueText)}<i>/</i>${textValue(stat.maxText)}</b>${bar(stat.value, stat.max, 'ink')}</div>`).join('')}</div>` : ''}
    </article>`).join('')}</div>`;
}

function signBody(view: Extract<NteCardView, { kind: 'sign' }>, assets: NteAssetMap): string {
  const today = view.todaySigned === null ? `<span class="missing">${MISSING}</span>` : view.todaySigned ? '<span class="own own-yes">已签到</span>' : '<span class="own own-no">未签到</span>';
  return `<div class="sign-head">
      <div class="fact"><span>${view.month === null ? '本月' : `${e(view.month)} 月`}累计</span><b>${value(view.days)}<small>天</small></b></div>
      <div class="fact"><span>今日</span><b>${today}</b></div>
      <div class="fact"><span>可补签</span><b>${value(view.reSignCount)}<small>次</small></b></div>
    </div>
    ${view.rewards.length ? `<div class="calendar">${view.rewards.map(reward => `<div class="day day-${reward.state}">
      <span class="day-no">${reward.day}</span>
      ${asset(assets, reward.iconUrl, reward.name ?? '奖励', 'day-icon')}
      <span class="day-name">${textValue(reward.name)}</span>
      <span class="day-count">×${value(reward.count)}</span>
      <span class="day-state">${SIGN_STATE_LABEL[reward.state]}</span>
    </div>`).join('')}</div>` : empty('本月暂无签到奖励')}`;
}

function menuBody(items: Array<{ command: string; description: string }>): string {
  if (!items.length) return empty('暂无可用指令');
  return `<div class="menu">${items.map((item, index) => `<div class="menu-item"><span class="menu-no">${String(index + 1).padStart(2, '0')}</span><div><b>${e(item.command)}</b><span>${e(item.description)}</span></div></div>`).join('')}</div>`;
}

function summaryBody(view: Extract<NteCardView, { kind: 'summary' }>, assets: NteAssetMap): string {
  const lines = view.lines.length ? `<div class="lines">${view.lines.map(line => line.trim() ? `<p>${e(line)}</p>` : '<p class="gap"></p>').join('')}</div>` : '';
  const images = view.images.length ? `<div class="gallery">${view.images.map(image => asset(assets, image.url, image.label, 'gallery-img')).join('')}</div>${view.omittedImages ? `<p class="note">另有 ${view.omittedImages} 张图片未在卡片中展示</p>` : ''}` : '';
  return lines + images || empty('暂无内容');
}

const CARD_CSS = `
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:${CARD_WIDTH}px;background:#121317}
body{font-family:"Noto Sans CJK SC","Source Han Sans SC","Microsoft YaHei",sans-serif;color:#17191e;-webkit-font-smoothing:antialiased}
.card{width:${CARD_WIDTH}px;background:#efe7d4;background-image:linear-gradient(rgba(23,25,30,.045) 1px,transparent 1px),linear-gradient(90deg,rgba(23,25,30,.045) 1px,transparent 1px);background-size:24px 24px;position:relative;overflow:hidden}
.num{font-variant-numeric:tabular-nums;font-weight:800}
.dim{color:#7d7666}.num.dim{color:#7d7666;font-weight:700}
.missing{color:#a2603a;font-weight:600;font-size:.86em;letter-spacing:.5px}
.small{font-size:14px}
.slash{margin:0 3px;color:#a59d8a;font-weight:400}
.mast{background:#17191e;color:#f4eedf;position:relative}
.stripe{height:10px;background:repeating-linear-gradient(135deg,#c9f23a 0 14px,#17191e 14px 28px)}
.mast-row{display:flex;justify-content:space-between;align-items:center;gap:24px;padding:28px 36px 30px}
.eyebrow{display:flex;align-items:center;gap:10px;font-size:14px;letter-spacing:4px;color:#c9f23a;font-weight:700}
.dot{width:10px;height:10px;border-radius:50%;background:#c9f23a;box-shadow:0 0 0 4px rgba(201,242,58,.18)}
h1{font-size:46px;line-height:1.1;font-weight:900;letter-spacing:2px;margin-top:10px}
.subtitle{margin-top:8px;font-size:18px;color:#b8b2a2;letter-spacing:1px}
.ident{display:flex;align-items:center;gap:16px;padding:12px 18px 12px 12px;border:1.5px solid #3a3d44;border-radius:18px;background:#202227;max-width:470px}
.ident-avatar{width:76px;height:76px;border-radius:14px;object-fit:cover;background:#2b2e34;flex:none;border:2px solid #c9f23a}
.ident-name{font-size:26px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:340px}
.ident-meta{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.chip{display:inline-flex;align-items:center;padding:3px 10px;border-radius:999px;background:#2f3238;color:#e7e1d1;font-size:14px;font-weight:600;font-variant-numeric:tabular-nums}
.chip.lime{background:#c9f23a;color:#17191e}
.sheet{padding:28px 32px 18px;display:flex;flex-direction:column;gap:20px}
.foot{display:flex;justify-content:space-between;align-items:center;padding:16px 36px 20px;font-size:14px;color:#6c6657;border-top:2px dashed rgba(23,25,30,.18)}
.foot .sep{display:inline-block;width:5px;height:5px;margin:0 12px 2px;border-radius:50%;background:#a59d8a}
.foot-mark{letter-spacing:3px;font-weight:800;color:#b2aa96;font-size:12px}
.panel{position:relative;border:2px solid #17191e;border-radius:18px;background:#faf6eb;padding:30px 20px 18px}
.panel-tab{position:absolute;top:-14px;left:18px;padding:3px 14px;background:#17191e;color:#c9f23a;font-size:13px;font-weight:800;letter-spacing:2px;border-radius:8px}
.empty{padding:22px;text-align:center;color:#857d6b;font-size:17px;border:1.5px dashed #c9bfa6;border-radius:14px;background:rgba(255,255,255,.35)}
.note{font-size:13px;color:#857d6b;text-align:center}
.asset-missing{display:inline-flex;align-items:center;justify-content:center;text-align:center;overflow:hidden;background:repeating-linear-gradient(135deg,#ddd3bb 0 8px,#e6ddc7 8px 16px);color:#6f6754;font-size:12px;font-weight:700;line-height:1.2;padding:4px;border:1.5px dashed #b4a988}
.asset-missing>span{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-all}
.bar{height:10px;border-radius:6px;background:rgba(23,25,30,.12);overflow:hidden;position:relative}
.bar i{display:block;height:100%;border-radius:6px}
.bar-lime i{background:linear-gradient(90deg,#9ccc12,#c9f23a)}
.bar-amber i{background:linear-gradient(90deg,#f08a24,#ffbf47)}
.bar-ink i{background:#17191e}
.bar-unknown{background:repeating-linear-gradient(135deg,rgba(23,25,30,.12) 0 6px,transparent 6px 12px)}
.gauges{display:grid;grid-template-columns:1fr 1fr;gap:18px}
.gauge{background:#17191e;color:#f4eedf;border-radius:20px;padding:22px 24px;display:flex;flex-direction:column;gap:14px;position:relative;overflow:hidden}
.gauge::after{content:"";position:absolute;right:-30px;top:-30px;width:120px;height:120px;border-radius:50%;border:16px solid rgba(201,242,58,.08)}
.gauge-amber::after{border-color:rgba(255,191,71,.1)}
.gauge-head{display:flex;align-items:center;gap:10px}
.gauge-code{font-size:12px;font-weight:800;letter-spacing:2px;padding:2px 8px;border-radius:6px;background:#c9f23a;color:#17191e}
.gauge-amber .gauge-code{background:#ffbf47}
.gauge-label{font-size:20px;font-weight:800;letter-spacing:2px}
.gauge-value{font-size:54px;line-height:1}
.gauge .num.dim,.gauge .slash{color:#8e897b}
.gauge .missing{color:#ffbf8a;font-size:26px}
.gauge .bar{height:14px;background:rgba(255,255,255,.12)}
.gauge .bar-unknown{background:repeating-linear-gradient(135deg,rgba(255,255,255,.14) 0 6px,transparent 6px 12px)}
.gauge-note{font-size:14px;color:#a7a191;font-weight:700;letter-spacing:1px}
.tiles{display:grid;grid-template-columns:1fr 1fr;gap:18px}
.tile{border:2px solid #17191e;border-radius:18px;background:#faf6eb;padding:18px 22px;display:flex;flex-direction:column;gap:10px}
.tile-label{font-size:17px;font-weight:800;color:#4b473d;letter-spacing:1px}
.tile-value{font-size:36px;line-height:1}
.facts{display:grid;grid-template-columns:repeat(5,1fr);gap:12px}
.fact{border:2px solid #17191e;border-radius:14px;background:#faf6eb;padding:12px 14px;display:flex;flex-direction:column;gap:6px}
.fact>span{font-size:14px;color:#6c6657;font-weight:700}
.fact>b{font-size:26px;line-height:1.1}
.fact small{font-size:14px;margin-left:3px;color:#6c6657}
.avatars{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.avatar-sm{width:68px;height:68px;border-radius:14px;object-fit:cover;background:#e3dac4;border:2.5px solid #b8ad94}
.avatar-sm.q-S{border-color:#f08a24}.avatar-sm.q-A{border-color:#8f6ae6}
.avatar-xs{width:40px;height:40px;border-radius:10px;object-fit:cover;background:#e3dac4;font-size:9px}
.more{font-weight:800;color:#6c6657;padding:0 8px}
.mini-areas{display:grid;grid-template-columns:repeat(2,1fr);gap:12px}
.mini-area{display:grid;grid-template-columns:120px 1fr;grid-template-rows:auto auto;gap:6px 12px;align-items:center}
.mini-area-img{grid-row:1 / span 2;width:120px;height:58px;border-radius:10px;object-fit:cover;background:#e3dac4}
.mini-area-text{display:flex;justify-content:space-between;gap:8px;font-size:17px}
.collects{display:grid;grid-template-columns:1fr 1fr;gap:14px}
.collect{display:flex;gap:14px;align-items:center}
.collect-img{width:150px;height:90px;border-radius:12px;object-fit:cover;background:#e3dac4;flex:none}
.collect-text{display:flex;flex-direction:column;gap:4px}
.collect-label{font-size:14px;font-weight:800;color:#6c6657;letter-spacing:1px}
.collect-text b{font-size:26px}
.collect-show{font-size:14px;color:#4b473d}
.roster{display:grid;grid-template-columns:repeat(4,1fr);gap:14px}
.r-card{border:2px solid #17191e;border-radius:16px;background:#faf6eb;overflow:hidden;display:flex;flex-direction:column}
.r-art{position:relative;background:linear-gradient(160deg,#2a2c33,#17191e);aspect-ratio:1/1}
.q-S .r-art{background:linear-gradient(160deg,#ffb35c,#c55d12)}
.q-A .r-art{background:linear-gradient(160deg,#b394ff,#5b3fb5)}
.r-avatar{width:100%;height:100%;object-fit:cover;display:flex}
.r-art .q-badge{position:absolute;left:8px;top:8px}
.r-name{font-size:19px;font-weight:900;padding:10px 12px 2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.r-tags{display:flex;align-items:center;gap:6px;padding:0 12px;font-size:13px;color:#4b473d;min-height:26px}
.r-stats{display:grid;grid-template-columns:repeat(3,1fr);border-top:1.5px dashed #c9bfa6;margin-top:6px}
.r-stats div{padding:7px 0;text-align:center}
.r-stats dt{font-size:11px;color:#857d6b;font-weight:700}
.r-stats dd{font-size:17px}
.icon-xs{width:24px;height:24px;object-fit:contain;flex:none;font-size:7px;padding:1px;border-radius:6px}
.icon-sm{width:34px;height:34px;object-fit:contain;flex:none;font-size:8px;border-radius:8px;background:#17191e;padding:3px}
.q-badge{display:inline-grid;place-items:center;width:30px;height:30px;border-radius:8px;font-weight:900;font-size:17px;background:#5e5a52;color:#fff;flex:none;font-family:"DejaVu Sans",sans-serif}
.q-badge.q-S{background:#f08a24}.q-badge.q-A{background:#8f6ae6}.q-badge.q-B{background:#3f86d9}.q-badge.q-C{background:#4ca36b}
.hero{display:grid;grid-template-columns:340px 1fr;gap:22px;border:2px solid #17191e;border-radius:22px;background:#faf6eb;overflow:hidden}
.hero-art{background:radial-gradient(circle at 50% 30%,#3a3d46,#17191e 70%);display:flex;align-items:flex-end;justify-content:center;min-height:470px}
.hero.q-S .hero-art{background:radial-gradient(circle at 50% 30%,#ffb35c,#7b3608 75%)}
.hero.q-A .hero-art{background:radial-gradient(circle at 50% 30%,#b394ff,#36246f 75%)}
.portrait{width:100%;height:470px;object-fit:cover;object-position:top center;display:flex}
.portrait.asset-missing{background:transparent;border:none;color:#e9e2cf;font-size:22px}
.hero-info{padding:22px 24px 22px 0;display:flex;flex-direction:column;gap:14px}
.hero-name{display:flex;align-items:center;gap:12px}
.hero-name h2{font-size:38px;font-weight:900;letter-spacing:2px}
.hero-tags{display:flex;align-items:center;gap:8px}
.hero-tags .chip{background:#17191e;color:#c9f23a}
.hero-levels{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
.hero-levels div{border:1.5px solid #17191e;border-radius:12px;padding:8px 10px}
.hero-levels dt{font-size:12px;color:#6c6657;font-weight:700}
.hero-levels dd{font-size:24px}
.pips{display:flex;gap:6px}
.pips i{width:34px;height:34px;display:grid;place-items:center;border-radius:50%;border:2px solid #b8ad94;color:#a59d8a;font-style:normal;font-weight:800;font-size:14px}
.pips i.on{background:#c9f23a;border-color:#17191e;color:#17191e}
.pips-missing{font-size:14px;color:#a2603a;font-weight:600}
.stats{display:grid;grid-template-columns:1fr 1fr;gap:6px 14px}
.stat{display:flex;align-items:center;gap:8px;padding:6px 0;border-bottom:1px dashed #d4cab2;font-size:16px}
.stat-name{flex:1;color:#4b473d}
.stat-value{font-weight:800;font-variant-numeric:tabular-nums}
.skills{display:grid;grid-template-columns:repeat(6,1fr);gap:10px}
.skill{display:flex;flex-direction:column;align-items:center;gap:6px;text-align:center}
.skill-icon{width:64px;height:64px;border-radius:50%;background:#17191e;object-fit:contain;padding:6px;font-size:9px;color:#e9e2cf;border:none}
.skill-name{font-size:14px;font-weight:700;line-height:1.25}
.skill-lv{font-size:12px;color:#6c6657;font-weight:700}
.fork{display:flex;gap:18px;align-items:flex-start;margin-bottom:12px}
.fork-icon{width:120px;height:120px;border-radius:16px;background:#17191e;object-fit:contain;padding:8px;flex:none;color:#e9e2cf}
.fork-main{display:flex;flex-direction:column;gap:8px;flex:1}
.fork-title{display:flex;align-items:center;gap:10px;font-size:22px}
.fork-levels{display:flex;gap:16px;font-size:15px;color:#4b473d}
.fork-buff b{font-size:16px}
.fork-buff p{font-size:14px;color:#4b473d;line-height:1.55;margin-top:4px;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}
.suit-name{font-size:22px;font-weight:900;margin-bottom:12px}
.drives{display:grid;grid-template-columns:repeat(2,1fr);gap:12px}
.drive{border:1.5px solid #17191e;border-radius:14px;padding:12px;background:#fffdf6;display:flex;flex-direction:column;gap:8px}
.drive-head{display:flex;gap:10px;align-items:center}
.drive-head div{display:flex;flex-direction:column}
.drive-head b{font-size:16px}
.drive-head span{font-size:13px;color:#6c6657}
.drive-icon{width:48px;height:48px;border-radius:10px;background:#17191e;object-fit:contain;padding:4px;font-size:8px;color:#e9e2cf}
.drive-main span{display:inline-block;padding:3px 10px;border-radius:8px;background:#17191e;color:#c9f23a;font-size:14px;margin:0 6px 4px 0}
.drive-main b{color:#fff}
.drive-subs{display:flex;flex-wrap:wrap;gap:4px 12px;font-size:13px;color:#4b473d}
.stamp{align-self:flex-end;transform:rotate(-4deg);border:3px solid #c1441f;color:#c1441f;font-weight:900;font-size:22px;padding:6px 18px;border-radius:10px;letter-spacing:3px;margin-bottom:-8px}
.pools{display:grid;grid-template-columns:repeat(3,1fr);gap:14px}
.pool{background:#17191e;color:#f4eedf;border-radius:18px;padding:18px 20px;display:flex;flex-direction:column;gap:8px}
.pool-name{font-size:18px;font-weight:800;color:#c9f23a;letter-spacing:1px}
.pool-big{font-size:46px;line-height:1}
.pool-big small{font-size:16px;margin-left:4px;color:#a7a191}
.pool-row{display:flex;justify-content:space-between;font-size:15px;color:#c8c2b2;border-top:1px dashed #3a3d44;padding-top:6px}
.pool-row b{color:#f4eedf}
.pool .missing{color:#ffbf8a}
.timeline{list-style:none;display:grid;grid-template-columns:1fr 1fr;gap:10px}
.timeline li{display:grid;grid-template-columns:52px 1fr auto;grid-template-rows:auto auto;gap:2px 12px;align-items:center;padding:10px 12px;border:1.5px solid #17191e;border-radius:14px;background:#fffdf6}
.tl-icon{grid-row:1 / span 2;width:52px;height:52px;border-radius:12px;object-fit:cover;background:#f08a24;font-size:8px}
.tl-text{display:flex;flex-direction:column}
.tl-text b{font-size:15px}
.tl-text span{font-size:12px;color:#6c6657}
.tl-count{font-size:16px;font-weight:800;text-align:right}
.tl-time{grid-column:2 / span 2;font-size:12px;color:#6c6657;font-variant-numeric:tabular-nums}
.areas{display:grid;grid-template-columns:1fr 1fr;gap:16px}
.area{border:2px solid #17191e;border-radius:18px;background:#faf6eb;overflow:hidden;display:flex;flex-direction:column;gap:12px;padding-bottom:14px}
.area>.bar{margin:0 16px}
.area-art{position:relative;height:170px;background:#2a2c33}
.area-img{width:100%;height:170px;object-fit:cover;display:flex}
.area-overlay{position:absolute;left:0;right:0;bottom:0;padding:24px 16px 12px;background:linear-gradient(transparent,rgba(23,25,30,.88));color:#fff;display:flex;justify-content:space-between;align-items:flex-end}
.area-overlay b{font-size:24px;font-weight:900;letter-spacing:1px}
.area-overlay span{font-size:20px}
.area-overlay .num.dim,.area-overlay .slash{color:#cfc8b6}
.area-details{list-style:none;padding:0 16px;display:grid;grid-template-columns:1fr 1fr;gap:4px 14px}
.area-details li{display:flex;justify-content:space-between;font-size:14px;border-bottom:1px dashed #d4cab2;padding:4px 0}
.area>.empty{margin:0 16px}
.ach-head{display:grid;grid-template-columns:1.3fr 1fr;gap:16px}
.ach-total{background:#17191e;color:#f4eedf;border-radius:18px;padding:20px 24px;display:flex;flex-direction:column;gap:10px}
.ach-total span{font-size:16px;color:#c9f23a;font-weight:800;letter-spacing:2px}
.ach-total b{font-size:44px;line-height:1}
.ach-total .num.dim,.ach-total .slash{color:#8e897b}
.ach-total .bar{background:rgba(255,255,255,.12)}
.medals{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
.medal{border:2px solid #17191e;border-radius:16px;background:#faf6eb;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;font-size:24px}
.medal i{width:30px;height:30px;border-radius:50%;border:3px solid #17191e}
.medal span{font-size:13px;color:#6c6657;font-weight:700}
.medal.gold i{background:#f2c14e}.medal.silver i{background:#cfd6dd}.medal.bronze i{background:#c98a5a}
.cats{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}
.cat{display:flex;gap:12px;align-items:center;border:1.5px solid #17191e;border-radius:14px;padding:12px;background:#faf6eb}
.cat-icon{width:56px;height:56px;object-fit:contain;flex:none;border-radius:12px;background:#17191e;padding:4px;font-size:9px;color:#e9e2cf}
.cat-text{flex:1;display:flex;flex-direction:column;gap:5px}
.cat-text b{font-size:16px}
.cat-text span{font-size:15px}
.count-line{font-size:18px;display:flex;align-items:baseline;gap:10px}
.count-line b{font-size:28px}
.own{display:inline-block;padding:2px 10px;border-radius:999px;font-size:13px;font-weight:800;white-space:nowrap}
.own-yes{background:#c9f23a;color:#17191e}
.own-no{background:#d8cfba;color:#5a5446}
.own-unknown{background:transparent;border:1.5px dashed #a2603a;color:#a2603a}
.houses{display:flex;flex-direction:column;gap:14px}
.house{display:grid;grid-template-columns:300px 1fr;gap:18px;border:2px solid #17191e;border-radius:18px;background:#faf6eb;padding:14px}
.house-img{width:300px;height:190px;border-radius:12px;object-fit:cover;background:#2a2c33;display:flex}
.is-locked .house-img,.is-locked .vehicle-img{filter:grayscale(1) contrast(.85);opacity:.75}
.house-info{display:flex;flex-direction:column;gap:10px}
.house-title{display:flex;align-items:center;justify-content:space-between;gap:10px}
.house-title b{font-size:22px}
.house-loc{font-size:14px;color:#6c6657}
.house-row{display:flex;align-items:center;gap:12px;font-size:15px}
.house-row>span:first-child{width:72px;color:#6c6657;font-weight:700;flex:none}
.furn{display:flex;flex-wrap:wrap;gap:6px}
.furn span{font-size:12px;padding:2px 8px;border-radius:6px;background:#e7dfcb}
.vehicles{display:grid;grid-template-columns:1fr 1fr;gap:14px}
.vehicle{border:2px solid #17191e;border-radius:18px;background:#faf6eb;padding:14px;display:flex;flex-direction:column;gap:10px}
.vehicle-img{width:100%;height:170px;border-radius:12px;object-fit:contain;background:linear-gradient(160deg,#2a2c33,#17191e);display:flex}
.vehicle-title{display:flex;justify-content:space-between;align-items:center;gap:10px}
.vehicle-title b{font-size:20px}
.v-base{display:flex;flex-wrap:wrap;gap:6px}
.v-base span{display:inline-flex;gap:6px;font-size:13px;padding:3px 10px;border-radius:8px;background:#17191e;color:#c8c2b2}
.v-base b{color:#c9f23a}
.v-adv{display:flex;flex-direction:column;gap:6px}
.v-adv div{display:grid;grid-template-columns:1fr auto;gap:2px 10px;font-size:13px}
.v-adv div .bar{grid-column:1 / span 2;height:6px}
.v-adv i{font-style:normal;color:#a59d8a;margin:0 2px}
.sign-head{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}
.calendar{display:grid;grid-template-columns:repeat(7,1fr);gap:8px}
.day{position:relative;border:1.5px solid #17191e;border-radius:12px;background:#faf6eb;padding:8px 6px;display:flex;flex-direction:column;align-items:center;gap:3px;text-align:center}
.day-no{position:absolute;left:6px;top:4px;font-size:11px;font-weight:800;color:#857d6b}
.day-icon{width:52px;height:52px;object-fit:contain;margin-top:8px;font-size:8px;border-radius:10px}
.day-name{font-size:12px;line-height:1.2;max-width:100%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.day-count{font-size:13px}
.day-state{font-size:11px;font-weight:800;color:#857d6b}
.day-signed{background:#17191e;color:#f4eedf}
.day-signed .day-state{color:#c9f23a}.day-signed .day-no{color:#8e897b}
.day-today{border:2.5px solid #9ccc12;box-shadow:0 0 0 3px rgba(201,242,58,.45)}
.day-today .day-state{color:#5c7a00}
.day-unknown{border-style:dashed}
.menu{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.menu-item{display:flex;gap:14px;align-items:flex-start;border:2px solid #17191e;border-radius:16px;background:#faf6eb;padding:14px 16px}
.menu-no{font-size:13px;font-weight:900;background:#17191e;color:#c9f23a;border-radius:8px;padding:4px 8px;font-variant-numeric:tabular-nums}
.menu-item div{display:flex;flex-direction:column;gap:4px}
.menu-item b{font-size:18px;word-break:keep-all;overflow-wrap:break-word}
.menu-item span{font-size:14px;color:#5a5446;line-height:1.45}
.lines{border:2px solid #17191e;border-radius:18px;background:#faf6eb;padding:20px 24px;display:flex;flex-direction:column;gap:8px}
.lines p{font-size:18px;line-height:1.6;white-space:pre-wrap;word-break:break-word}
.lines p.gap{height:4px}
.gallery{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.gallery-img{width:100%;max-height:520px;object-fit:contain;border-radius:14px;background:#17191e;border:2px solid #17191e;display:flex;min-height:160px}
`;

// ---------------------------------------------------------------------------
// Renderer
// ---------------------------------------------------------------------------

interface GuardedPage {
  setJavaScriptEnabled?(enabled: boolean): Promise<unknown>;
  setRequestInterception?(enabled: boolean): Promise<unknown>;
  on?(event: 'request', handler: (request: InterceptedRequest) => void): unknown;
}

interface InterceptedRequest {
  url(): string;
  continue(): Promise<unknown>;
  abort(reason?: string): Promise<unknown>;
}

export interface NteRendererOptions {
  cacheDir: string;
  fetchImpl?: typeof fetch;
  logger?: { warn(message: string): void };
}

export class NteRenderer {
  private readonly assets: NteAssetCache;

  constructor(private readonly puppeteer: FeatureMenuPuppeteerLike, options: NteRendererOptions) {
    this.assets = new NteAssetCache({ cacheDir: join(options.cacheDir, 'images'), fetchImpl: options.fetchImpl, logger: options.logger });
  }

  query(result: NteQueryResult, options?: NteQueryRenderOptions): Promise<NteRenderedCard> {
    return this.render(buildNteQueryView(result, options));
  }

  menu(items: Array<{ command: string; description: string }>): Promise<NteRenderedCard> {
    return this.render(buildNteMenuView(items));
  }

  summary(title: string, lines: string[], options?: { images?: string[]; subtitle?: string }): Promise<NteRenderedCard> {
    return this.render(buildNteSummaryView(title, lines, options));
  }

  private async render(view: NteCardView): Promise<NteRenderedCard> {
    const loaded = await this.assets.loadMany(collectNteCardAssets(view));
    const assets = new Map([...loaded].map(([url, result]) => [url, result.ok ? result.dataUri : null]));
    const image = await this.screenshot(renderNteCardHtml(view, assets));
    return { image, contextText: nteCardContext(view) };
  }

  private async screenshot(html: string): Promise<Buffer> {
    const directory = await mkdtemp(join(tmpdir(), 'qqbot-nte-card-'));
    try {
      const file = join(directory, 'card.html');
      await writeFile(file, html, 'utf8');
      const fileUrl = pathToFileURL(file).href;
      const page = await this.puppeteer.page();
      try {
        const guarded = page as unknown as GuardedPage;
        await guarded.setJavaScriptEnabled?.(false);
        if (guarded.setRequestInterception && guarded.on) {
          await guarded.setRequestInterception(true);
          guarded.on('request', request => {
            const url = request.url();
            void (url === fileUrl || url.startsWith('data:image/') ? request.continue() : request.abort('blockedbyclient'));
          });
        }
        await page.setViewport?.({ width: CARD_WIDTH, height: 1200, deviceScaleFactor: 2 });
        await page.goto(fileUrl, { waitUntil: 'load', timeout: 20_000 });
        const root = await page.$('#nte-card');
        const box = await root?.boundingBox();
        if (!box) throw new NteRenderError('render_failed', '异环卡片布局失败');
        const shot = await page.screenshot({ type: 'png', clip: { x: Math.floor(box.x), y: Math.floor(box.y), width: Math.ceil(box.width), height: Math.ceil(box.height) } });
        return typeof shot === 'string' ? Buffer.from(shot, 'base64') : Buffer.from(shot);
      } finally {
        await page.close();
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}
