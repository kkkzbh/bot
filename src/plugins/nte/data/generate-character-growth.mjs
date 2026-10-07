#!/usr/bin/env node
// Regenerates character-growth.ts from pinned upstream data tables.
// Usage: node src/plugins/nte/data/generate-character-growth.mjs
// Update the pinned commits and SHA-256 values deliberately when refreshing; see README.md.
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ASSETS_REPOSITORY = 'https://github.com/Waifus-Grace/NTE_Assets';
const ASSETS_COMMIT = 'cef09a29d4d92c7b1e0b950d89ba8c75b1c529e7';
const ASSETS_GAME_VERSION = '1.4.5 (Global)';
const META_REPOSITORY = 'https://cnb.cool/tyql688/NteMeta';
const META_COMMIT = '1e845660f3c29ffba25dfd97cd46ab2314cdfc2b';
const OFFICIAL_TEAM_URL = 'https://bbs-api.tajiduo.com/apihub/awapi/yh/team';

const ASSET_FILES = {
  upgrade: {
    path: 'DataTable/Character/DT_CharacterUpgradeDataTable.json',
    sha256: 'd5c72419b7dc97d79c96ee461560ce488ce0b40dc2b3e006e7b4dee08d9ce6b3',
  },
  breakthrough: {
    path: 'DataTable/Character/DT_CharacterBreakthroughDataTable.json',
    sha256: '312340944b9e33f24e7a46cf9bbb9b46a4b3745e3201e44ded2995a5c62386e4',
  },
  character: { path: 'DataTable/Character/DT_Character.json', sha256: null },
  items: { path: 'DataTable/Inventory/DT_ItemConfig.json', sha256: null },
  capital: { path: 'DataTable/Inventory/DT_CapitalItemConfig.json', sha256: null },
  forkUpgrade: { path: 'DataTable/Fork/DT_ForkUpgradeData.json', sha256: null },
};
const EXP_ITEM_IDS = ['CharacterUpMaterial_lv1', 'CharacterUpMaterial_lv2', 'CharacterUpMaterial_lv3'];

async function download(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`GET ${url} -> HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

async function loadAssets() {
  const loaded = {};
  for (const [key, file] of Object.entries(ASSET_FILES)) {
    const url = `https://raw.githubusercontent.com/Waifus-Grace/NTE_Assets/${ASSETS_COMMIT}/${file.path}`;
    const body = await download(url);
    const digest = sha256(body);
    if (file.sha256 && digest !== file.sha256) throw new Error(`${file.path} sha256 ${digest} != pinned ${file.sha256}`);
    loaded[key] = { rows: JSON.parse(body.toString('utf8'))[0].Rows, path: file.path, sha256: digest };
  }
  return loaded;
}

async function loadMeta(path) {
  const body = await download(`${META_REPOSITORY}/-/git/raw/${META_COMMIT}/${path}`);
  return { json: JSON.parse(body.toString('utf8')), sha256: sha256(body) };
}

function rowById(rows, id) {
  const key = Object.keys(rows).find((candidate) => candidate.toLowerCase() === id.toLowerCase());
  if (!key) throw new Error(`row ${id} not found`);
  return rows[key];
}

function parseItemList(value) {
  if (!value) return [];
  return value.split(',').map((entry) => {
    const [id, amount] = entry.split(':');
    const quantity = Number(amount);
    if (!id || !Number.isSafeInteger(quantity) || quantity <= 0) throw new Error(`invalid item list ${value}`);
    return { id, quantity };
  });
}

async function main() {
  const assets = await loadAssets();
  const charMeta = await loadMeta('char_meta.json');
  const team = JSON.parse((await download(OFFICIAL_TEAM_URL)).toString('utf8'));
  if (team.code !== 0 || !Array.isArray(team.data)) throw new Error('official team list unavailable');
  const officialNames = new Map(team.data.map((entry) => [String(entry.id), String(entry.name)]));

  // The fork table shows the row convention: row N is the EXP needed to reach level N (lv1 costs 0).
  const forkFirst = assets.forkUpgrade.rows.upgrade_pack_Fork_rank5_1_1;
  if (forkFirst?.NeedExp !== 0 || forkFirst.ModifyPack !== 'Fork_rank5_1_lv1') throw new Error('fork row convention changed');

  const upgradeRows = assets.upgrade.rows;
  const maxLevel = Object.keys(upgradeRows).length;
  const levelExp = [];
  for (let level = 2; level <= maxLevel; level += 1) {
    const exp = upgradeRows[`character_Upgrade_${level}`]?.NeedExp;
    if (!Number.isSafeInteger(exp) || exp <= 0) throw new Error(`missing EXP row for level ${level}`);
    levelExp.push({ level, exp });
  }

  const itemName = (id) => {
    if (id.toLowerCase() === 'gold') return rowById(assets.capital.rows, 'Gold').ItemName.SourceString;
    return rowById(assets.items.rows, id).ItemName.SourceString;
  };

  const expItems = EXP_ITEM_IDS.map((id) => {
    const row = rowById(assets.items.rows, id);
    const evidence = row.UseContext.SourceString;
    const match = /可以提供(\d+)点的角色经验/.exec(evidence);
    if (!match) throw new Error(`EXP item ${id} description changed: ${evidence}`);
    return { id, name: row.ItemName.SourceString, exp: Number(match[1]) };
  });

  const roster = [...new Set([...officialNames.keys(), ...Object.keys(charMeta.json)])].sort();
  const breakthroughRows = assets.breakthrough.rows;
  const characters = [];
  const crossCheckFiles = [];
  for (const id of roster) {
    const character = assets.character.rows[id];
    if (!character) throw new Error(`character ${id} missing from DT_Character`);
    if (character.ElementData.UpgradePackId !== 'character_Upgrade') throw new Error(`character ${id} uses another EXP pack`);
    const pack = character.ElementData.BreakthroughPackId.toLowerCase();
    const stages = Object.entries(breakthroughRows)
      .filter(([key]) => key.toLowerCase().startsWith(`${pack}_`))
      .map(([key, row]) => ({ stage: Number(key.slice(pack.length + 1)), row }))
      .sort((left, right) => left.stage - right.stage);
    if (stages.length === 0 || stages[stages.length - 1].row.MaxCharacterLevel !== maxLevel) {
      throw new Error(`character ${id} breakthrough pack ${pack} incomplete`);
    }
    const breakthroughs = [];
    for (let index = 1; index < stages.length; index += 1) {
      const previous = stages[index - 1].row;
      const row = stages[index].row;
      const items = [...parseItemList(row.NeedItems), ...parseItemList(row.NeedGolds)]
        .map((item) => ({ id: item.id.toLowerCase() === 'gold' ? 'gold' : item.id, name: itemName(item.id), quantity: item.quantity }));
      breakthroughs.push({
        level: previous.MaxCharacterLevel,
        maxLevel: row.MaxCharacterLevel,
        identificationLevel: row.NeedMaxWorldLevel,
        items,
      });
    }

    // Independent cross-check against NteMeta's curated per-character breakthrough rows.
    const meta = await loadMeta(`data/char/${id}.json`);
    crossCheckFiles.push({ path: `data/char/${id}.json`, sha256: meta.sha256 });
    const metaRows = meta.json.breakthrough.map((entry) => JSON.stringify({
      level: Number(entry.level),
      items: entry.items.map((item) => [item.id.toLowerCase(), item.name, item.amount]).sort(),
    }));
    const ourRows = breakthroughs.map((entry) => JSON.stringify({
      level: entry.level,
      items: entry.items.map((item) => [item.id.toLowerCase(), item.name, item.quantity]).sort(),
    }));
    if (JSON.stringify(metaRows) !== JSON.stringify(ourRows)) throw new Error(`character ${id} breakthrough differs from NteMeta`);

    const metaEntry = charMeta.json[id];
    const sourceName = character.ItemName.SourceString;
    const name = metaEntry?.name ?? officialNames.get(id) ?? sourceName;
    const aliases = [...new Set([sourceName, officialNames.get(id), ...(metaEntry?.aliases ?? [])].filter(Boolean))]
      .filter((alias) => alias !== name);
    characters.push({ id, name, aliases, breakthroughs });
  }

  const payload = {
    dataVersion: `NTE_Assets ${ASSETS_GAME_VERSION} @ ${ASSETS_COMMIT.slice(0, 7)}`,
    gameVersion: ASSETS_GAME_VERSION,
    sourceUrl: `${ASSETS_REPOSITORY}/tree/${ASSETS_COMMIT}/DataTable/Character`,
    sources: [
      ...Object.values(assets).map((file) => ({
        repository: ASSETS_REPOSITORY,
        commit: ASSETS_COMMIT,
        path: file.path,
        sha256: file.sha256,
      })),
      { repository: META_REPOSITORY, commit: META_COMMIT, path: 'char_meta.json', sha256: charMeta.sha256 },
      ...crossCheckFiles.map((file) => ({ repository: META_REPOSITORY, commit: META_COMMIT, ...file })),
    ],
    maxLevel,
    levelExp,
    expItems,
    characters,
  };
  const checksum = sha256(Buffer.from(JSON.stringify(payload)));
  const output = [
    '// Generated by generate-character-growth.mjs from pinned upstream data tables. Do not edit by hand.',
    `export const NTE_CHARACTER_GROWTH_CHECKSUM = '${checksum}';`,
    '',
    `export const NTE_CHARACTER_GROWTH = ${JSON.stringify(payload, null, 2)} as const;`,
    '',
  ].join('\n');
  const target = join(dirname(fileURLToPath(import.meta.url)), 'character-growth.ts');
  await writeFile(target, output);
  process.stdout.write(`wrote ${target} characters=${characters.length} checksum=${checksum}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
