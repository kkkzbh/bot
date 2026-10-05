import './fixtures.js';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { GenshinGachaIconResolver } from '../../../src/plugins/genshin/gacha-icon-resolver.js';
import {
  GenshinGachaService
} from '../../../src/plugins/genshin/gacha-records.js';
import { GenshinStore } from '../../../src/plugins/genshin/store.js';
import {
  GenshinTakumiClient,
  GenshinTakumiError
} from '../../../src/plugins/genshin/takumi-client.js';
import type {
  DatabaseLike
} from '../../../src/plugins/genshin/types.js';
import { completeQrBinding, createDatabase, createService, createTempDir, extractToken, gachaItem, gachaRecord, identity, jsonResponse, seedCredential } from './fixtures.js';

describe('genshin gacha records service', () => {
  it('syncs gacha records incrementally and stores per-pool sync state', async () => {
    const fetchGachaLogPage = vi.fn(async (_cookies, _role, _authKey, gachaType: string, endId: string) => {
      if (gachaType === '301' && endId === '0') {
        return {
          list: [
            gachaItem({ id: '1000000000000000003', name: '琴', time: '2026-07-08 19:32:00' }),
            gachaItem({ id: '1000000000000000002', name: '祭礼剑', itemType: '武器', rankType: '4', time: '2026-07-08 19:31:00' }),
            gachaItem({ id: '1000000000000000001', name: '飞天御剑', itemType: '武器', rankType: '3', time: '2026-07-08 19:30:00' }),
          ],
        };
      }
      return { list: [] };
    });
    const { service, database, client, kek } = createService({ fetchGachaLogPage, now: () => 1_000 });
    const started = await service.startBinding(identity());
    await completeQrBinding(service, extractToken(started.link));
    const gachaService = new GenshinGachaService(new GenshinStore(database as unknown as DatabaseLike), client as unknown as GenshinTakumiClient, kek, {
      timezone: 'Asia/Shanghai',
      requestIntervalMs: 0,
      now: () => 2_000,
    });

    const first = await gachaService.queryGachaRecords(identity());

    expect(first).toMatchObject({
      uid: '100000001',
      addedCount: 3,
      totalCount: 3,
      poolViews: expect.arrayContaining([
        expect.objectContaining({
          title: '角色活动祈愿',
          totalCount: 3,
          currentPity: 0,
          averageFivePityText: '3.0',
          historyRows: [expect.objectContaining({ name: '琴', pityCount: 3 })],
        }),
        expect.objectContaining({ title: '武器活动祈愿' }),
        expect.objectContaining({ title: '常驻祈愿' }),
      ]),
    });
    expect(database.tables.get('genshin_gacha_record')).toHaveLength(3);
    expect(database.tables.get('genshin_gacha_sync_state')).toHaveLength(6);
    expect(database.tables.get('genshin_gacha_record')?.map((row) => row.recordKey)).toContain('100000001:cn_gf01:1000000000000000003');

    fetchGachaLogPage.mockImplementation(async (_cookies, _role, _authKey, gachaType: string, endId: string) => {
      if (gachaType === '301' && endId === '0') {
        return {
          list: [
            gachaItem({ id: '1000000000000000004', name: '莫娜', time: '2026-07-08 19:33:00' }),
            gachaItem({ id: '1000000000000000003', name: '琴', time: '2026-07-08 19:32:00' }),
          ],
        };
      }
      return { list: [] };
    });

    const second = await gachaService.queryGachaRecords(identity());

    expect(second).toMatchObject({
      addedCount: 1,
      totalCount: 4,
      poolViews: expect.arrayContaining([
        expect.objectContaining({
          title: '角色活动祈愿',
          historyRows: [
            expect.objectContaining({ name: '莫娜', pityCount: 1 }),
            expect.objectContaining({ name: '琴', pityCount: 3 }),
          ],
        }),
      ]),
    });
    expect(database.tables.get('genshin_gacha_record')).toHaveLength(4);
    expect(database.tables.get('genshin_gacha_sync_state')?.find((row) => row.gachaType === '301')).toMatchObject({
      lastFetchedRecordId: '1000000000000000004',
      lastNewCount: 1,
    });
  });

  it('paces official gacha page requests across pools', async () => {
    const fetchGachaLogPage = vi.fn(async (_cookies: unknown, _role: unknown, _authKey: unknown, _gachaType: string, _endId: string) => ({ list: [] }));
    const sleep = vi.fn(async () => { });
    const { service, database, client, kek } = createService({ fetchGachaLogPage, now: () => 1_000 });
    const started = await service.startBinding(identity());
    await completeQrBinding(service, extractToken(started.link));
    const gachaService = new GenshinGachaService(new GenshinStore(database as unknown as DatabaseLike), client as unknown as GenshinTakumiClient, kek, {
      timezone: 'Asia/Shanghai',
      requestIntervalMs: 1_200,
      now: () => 2_000,
      sleep,
    });

    await gachaService.queryGachaRecords(identity());

    expect(fetchGachaLogPage).toHaveBeenCalledTimes(6);
    expect(fetchGachaLogPage.mock.calls.map((call) => call[3])).toEqual(['100', '200', '301', '400', '302', '500']);
    expect(sleep).toHaveBeenCalledTimes(5);
    expect(sleep).toHaveBeenCalledWith(1_200);
  });

  it('resolves missing gacha item ids through the runtime icon cache', async () => {
    const dir = createTempDir();
    const fetchGachaLogPage = vi.fn(async (_cookies, _role, _authKey, gachaType: string, endId: string) => {
      if (gachaType === '302' && endId === '0') {
        return {
          list: [
            gachaItem({
              gachaType: '302',
              itemId: '',
              name: '雾切之回光',
              itemType: '武器',
              rankType: '5',
              id: '1000000000000000005',
            }),
          ],
        };
      }
      return { list: [] };
    });
    const iconDictFetch = vi.fn(async () => jsonResponse({
      雾切之回光: 11509,
      西风剑: 11401,
    }));
    const { service, database, client, kek } = createService({ fetchGachaLogPage, now: () => 1_000 });
    const started = await service.startBinding(identity());
    await completeQrBinding(service, extractToken(started.link));
    const iconResolver = new GenshinGachaIconResolver({
      cachePath: join(dir, 'gacha-icon-cache.json'),
      fetchImpl: iconDictFetch as unknown as typeof fetch,
      now: () => 2_000,
    });
    const gachaService = new GenshinGachaService(new GenshinStore(database as unknown as DatabaseLike), client as unknown as GenshinTakumiClient, kek, {
      timezone: 'Asia/Shanghai',
      requestIntervalMs: 0,
      iconResolver,
      now: () => 2_000,
    });

    const view = await gachaService.queryGachaRecords(identity());

    expect(iconDictFetch).toHaveBeenCalledTimes(1);
    expect(view.poolViews.find((pool) => pool.title === '武器活动祈愿')?.historyRows[0]).toMatchObject({
      name: '雾切之回光',
      iconUrl: 'https://enka.network/ui/UI_EquipIcon_Sword_Narukami.png',
    });
    const cache = JSON.parse(await readFile(join(dir, 'gacha-icon-cache.json'), 'utf8'));
    expect(cache.entries['雾切之回光']).toMatchObject({
      itemId: '11509',
      iconName: 'UI_EquipIcon_Sword_Narukami',
      source: 'uigf-dict',
      updatedAt: 2_000,
    });
  });

  it('keeps local gacha records when official pages are empty', async () => {
    const database = createDatabase({
      genshin_gacha_record: [gachaRecord()],
    });
    const fetchGachaLogPage = vi.fn(async () => ({ list: [] }));
    const { client, kek } = createService({ database, fetchGachaLogPage });
    await seedCredential({ database, kek });
    const gachaService = new GenshinGachaService(new GenshinStore(database as unknown as DatabaseLike), client as unknown as GenshinTakumiClient, kek, {
      timezone: 'Asia/Shanghai',
      requestIntervalMs: 0,
      now: () => 2_000,
    });

    const view = await gachaService.queryGachaRecords(identity());

    expect(view).toMatchObject({
      addedCount: 0,
      totalCount: 1,
      poolViews: expect.arrayContaining([
        expect.objectContaining({
          title: '角色活动祈愿',
          currentPity: 0,
          historyRows: [expect.objectContaining({ name: '神里绫华', pityCount: 1 })],
        }),
      ]),
    });
    expect(database.tables.get('genshin_gacha_record')).toHaveLength(1);
  });

  it('reports missing binding and missing advanced cookie capability', async () => {
    const database = createDatabase();
    const { client, kek } = createService({ database });
    const gachaService = new GenshinGachaService(new GenshinStore(database as unknown as DatabaseLike), client as unknown as GenshinTakumiClient, kek, {
      timezone: 'Asia/Shanghai',
      requestIntervalMs: 0,
    });

    await expect(gachaService.queryGachaRecords(identity())).rejects.toThrow('请先发送“原神绑定”完成 UID 绑定。');

    await seedCredential({ database, kek, payload: { cookies: { ltoken: 'ltoken-only' } } });
    await expect(gachaService.queryGachaRecords(identity())).rejects.toThrow('当前绑定 Cookie 不包含 stoken + mid/stuid，不能读取抽卡记录。请重新发送“原神绑定”完成扫码绑定。');
  });

  it('surfaces takumi failures without rendering stale gacha records', async () => {
    const createGachaAuthKey = vi.fn(async () => {
      throw new GenshinTakumiError('authkey 失效。', { retcode: -100, diagnostic: 'test failure' });
    });
    const database = createDatabase({
      genshin_gacha_record: [gachaRecord()],
    });
    const { client, kek } = createService({ database, createGachaAuthKey });
    await seedCredential({ database, kek });
    const gachaService = new GenshinGachaService(new GenshinStore(database as unknown as DatabaseLike), client as unknown as GenshinTakumiClient, kek, {
      timezone: 'Asia/Shanghai',
      requestIntervalMs: 0,
    });

    await expect(gachaService.queryGachaRecords(identity())).rejects.toThrow('authkey 失效。');
    expect(database.tables.get('genshin_credential')?.[0]).toMatchObject({ lastFailureReason: 'authkey 失效。' });
  });
});
