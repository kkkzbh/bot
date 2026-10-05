import './fixtures.js';
import { describe, expect, it } from 'vitest';
import {
  buildGachaRecordsView,
  renderGenshinGachaRecordsImage
} from '../../../src/plugins/genshin/gacha-records.js';
import {
  buildGenshinStatusView,
  renderGenshinStatusHtml,
  renderGenshinStatusImage,
} from '../../../src/plugins/genshin/status-card.js';
import { gachaRecordKey } from '../../../src/plugins/genshin/store.js';
import { createPuppeteerHarness, dailyNote, gachaRecord, role } from './fixtures.js';

describe('genshin status card', () => {
  it('builds a live-note view with resource recovery and expedition states', () => {
    const view = buildGenshinStatusView({
      role: role(),
      note: dailyNote(),
      queriedAt: Date.UTC(2026, 6, 16, 10, 0, 0),
    }, 'Asia/Shanghai');

    expect(view).toMatchObject({
      nickname: '旅行者',
      uid: '100000001',
      regionName: '天空岛',
      levelText: '冒险等阶 60',
      resin: { current: 172, max: 200, state: 'warning' },
      homeCoin: { current: 2_180, max: 2_400, state: 'warning' },
      commissions: { finished: 4, total: 4, complete: true },
      weeklyDiscount: { remaining: 2, limit: 3 },
      transformer: { title: '冷却中', detail: '还需 1天3小时', ready: false },
      expeditionSummary: '已派遣 5/5 · 1 个可领取',
    });
    expect(view.resin.recoveryText).toContain('21:44');
    expect(view.expeditions.map((item) => item.statusText)).toEqual(['已完成', '1小时3分钟后完成']);

    const lockedHomeView = buildGenshinStatusView({
      role: role(),
      note: dailyNote({ currentHomeCoin: 0, maxHomeCoin: 0, homeCoinRecoverySeconds: 0 }),
      queriedAt: Date.UTC(2026, 6, 16, 10, 0, 0),
    }, 'Asia/Shanghai');
    expect(lockedHomeView.homeCoin).toMatchObject({
      percent: 0,
      recoveryText: '尚未解锁尘歌壶',
      unlocked: false,
    });
  });

  it('renders the live-note HTML as a PNG card', async () => {
    const { page, puppeteer, getNavigatedHtml } = createPuppeteerHarness();
    const view = buildGenshinStatusView({
      role: role({ nickname: '旅行者 <荧>' }),
      note: dailyNote(),
      queriedAt: Date.UTC(2026, 6, 16, 10, 0, 0),
    }, 'Asia/Shanghai');

    const html = renderGenshinStatusHtml(view);
    expect(html).toContain('原神实时便笺');
    expect(html).toContain('旅行者 &lt;荧&gt;');
    expect(html).toContain('UID 100000001');
    expect(html).not.toContain('UID 100****01');
    expect(html).not.toContain('在线状态');
    expect(html).toContain('原粹树脂');
    expect(html).toContain('172');
    expect(html).toContain('洞天宝钱');
    expect(html).toContain('参量质变仪');
    expect(html).toContain('UI_AvatarIcon_Side_Ayaka.png');

    const image = await renderGenshinStatusImage(puppeteer, view);
    expect(String(image)).toContain('image/png');
    expect(getNavigatedHtml()).toContain('id="genshin-status-card"');
    expect(page.screenshot).toHaveBeenCalledWith(expect.objectContaining({ type: 'png' }));
  });
});

describe('genshin gacha records renderer', () => {
  it('shows optional gacha pools only when records exist', () => {
    const emptyOptionalView = buildGachaRecordsView([gachaRecord()], {
      uid: '100000001',
      nickname: '旅行者',
      regionName: '天空岛',
      addedCount: 1,
      syncedAt: 1_788_891_000_000,
      timezone: 'Asia/Shanghai',
    });
    expect(emptyOptionalView.poolViews.map((pool) => pool.title)).toEqual(['角色活动祈愿', '武器活动祈愿', '常驻祈愿']);

    const withChronicledView = buildGachaRecordsView([
      gachaRecord(),
      gachaRecord({
        id: 2,
        recordKey: gachaRecordKey('100000001', 'cn_gf01', '1000000000000000002'),
        recordId: '1000000000000000002',
        gachaType: '500',
        uigfGachaType: '500',
        name: '集录五星',
        itemType: '角色',
        rankType: '5',
        time: '2026-07-08 19:29:00',
      }),
    ], {
      uid: '100000001',
      nickname: '旅行者',
      regionName: '天空岛',
      addedCount: 2,
      syncedAt: 1_788_891_000_000,
      timezone: 'Asia/Shanghai',
    });
    expect(withChronicledView.poolViews.map((pool) => pool.title)).toContain('集录祈愿');
    expect(withChronicledView.poolViews.find((pool) => pool.title === '集录祈愿')?.historyRows[0]).toMatchObject({
      name: '集录五星',
      badgeText: '集录',
    });
  });

  it('renders the gacha records view as a PNG image', async () => {
    const { page, puppeteer, getNavigatedHtml } = createPuppeteerHarness();
    const view = buildGachaRecordsView([
      gachaRecord(),
      gachaRecord({
        id: 2,
        recordKey: gachaRecordKey('100000001', 'cn_gf01', '1000000000000000002'),
        recordId: '1000000000000000002',
        name: '祭礼剑',
        itemType: '武器',
        rankType: '4',
        time: '2026-07-08 19:31:00',
      }),
      gachaRecord({
        id: 3,
        recordKey: gachaRecordKey('100000001', 'cn_gf01', '1000000000000000003'),
        recordId: '1000000000000000003',
        itemId: '11509',
        gachaType: '302',
        uigfGachaType: '302',
        name: '雾切之回光',
        itemType: '武器',
        rankType: '5',
        time: '2026-07-08 19:20:00',
      }),
      gachaRecord({
        id: 4,
        recordKey: gachaRecordKey('100000001', 'cn_gf01', '1000000000000000004'),
        recordId: '1000000000000000004',
        itemId: '14501',
        gachaType: '200',
        uigfGachaType: '200',
        name: '天空之卷',
        itemType: '武器',
        rankType: '5',
        time: '2026-07-08 19:10:00',
      }),
      gachaRecord({
        id: 5,
        recordKey: gachaRecordKey('100000001', 'cn_gf01', '1000000000000000005'),
        recordId: '1000000000000000005',
        itemId: '',
        name: '奈芙尔',
        itemType: '角色',
        rankType: '5',
        time: '2026-07-08 19:40:00',
      }),
      gachaRecord({
        id: 6,
        recordKey: gachaRecordKey('100000001', 'cn_gf01', '1000000000000000006'),
        recordId: '1000000000000000006',
        itemId: '',
        name: '西风剑',
        itemType: '武器',
        rankType: '4',
        time: '2026-07-08 19:41:00',
      }),
      gachaRecord({
        id: 7,
        recordKey: gachaRecordKey('100000001', 'cn_gf01', '1000000000000000007'),
        recordId: '1000000000000000007',
        itemId: '10000133',
        name: '桑多涅',
        itemType: '角色',
        rankType: '5',
        time: '2026-07-08 19:29:00',
      }),
      gachaRecord({
        id: 8,
        recordKey: gachaRecordKey('100000001', 'cn_gf01', '1000000000000000008'),
        recordId: '1000000000000000008',
        itemId: '',
        name: '奥黛塔',
        itemType: '角色',
        rankType: '5',
        time: '2026-07-08 19:28:00',
      }),
    ], {
      uid: '100000001',
      nickname: '旅行者',
      regionName: '天空岛',
      addedCount: 7,
      syncedAt: 1_788_891_000_000,
      timezone: 'Asia/Shanghai',
    });

    const image = await renderGenshinGachaRecordsImage(puppeteer, view);
    const html = getNavigatedHtml();

    expect(String(image)).toContain('image/png');
    expect(html).toContain('原神抽卡记录');
    expect(html).toContain('UID 100****01');
    expect(html).toContain('角色活动祈愿');
    expect(html).toContain('武器活动祈愿');
    expect(html).toContain('常驻祈愿');
    expect(html).not.toContain('集录祈愿');
    expect(html).not.toContain('新手祈愿');
    expect(html).toContain('data:image/svg+xml');
    expect(html).toContain('https://enka.network/ui/UI_AvatarIcon_Nefer.png');
    expect(html).toContain('https://enka.network/ui/UI_AvatarIcon_Ayaka.png');
    expect(html).toContain('file:///');
    expect(html).toContain('/genshin/assets/UI_AvatarIcon_Sandrone.png');
    expect(html).toContain('https://enka.network/ui/UI_AvatarIcon_Odette.png');
    expect(html).toContain('https://enka.network/ui/UI_EquipIcon_Sword_Narukami.png');
    expect(html).toContain('https://enka.network/ui/UI_EquipIcon_Catalyst_Dvalin.png');
    expect(html).toContain('已垫 1 抽');
    expect(html).toContain('奈芙尔');
    expect(html).toContain('桑多涅');
    expect(html).toContain('奥黛塔');
    expect(html).toContain('神里绫华');
    expect(html).toContain('雾切之回光');
    expect(html).toContain('天空之卷');
    expect(page.screenshot).toHaveBeenCalledWith(expect.objectContaining({ type: 'png' }));
  });
});
