import { featureViewText } from '../../shared/feature-reply.js';
import type { GenshinStatusView } from './status-card.js';
import type { GenshinGachaRecordsView } from './gacha-records.js';

export function genshinStatusContext(view: GenshinStatusView): string {
  return featureViewText('原神状态', {
    昵称: view.nickname, UID: view.uid, 区服: view.regionName, 等级: view.levelText,
    更新时间: view.updatedAtText,
    树脂: { 当前: view.resin.current, 上限: view.resin.max, 恢复: view.resin.recoveryText },
    洞天宝钱: view.homeCoin.unlocked ? { 当前: view.homeCoin.current, 上限: view.homeCoin.max, 恢复: view.homeCoin.recoveryText } : '未解锁',
    委托: view.commissions, 周本减半: view.weeklyDiscount,
    参量质变仪: view.transformer, 派遣: { 汇总: view.expeditionSummary, 状态: view.expeditions.map(item => item.statusText) },
  });
}

export function genshinGachaContext(view: GenshinGachaRecordsView): string {
  return featureViewText('原神抽卡记录', {
    UID: view.maskedUid, 昵称: view.nickname, 区服: view.regionName, 更新时间: view.syncedAtText,
    新增: view.addedCount, 总抽数: view.totalCount,
    卡池: view.poolViews.map(pool => ({
      名称: pool.title, 总抽数: pool.totalCount, 当前垫抽: pool.currentPity, 五星平均抽数: pool.averageFivePityText,
      记录: pool.historyRows.map(row => ({ 名称: row.name, 类型: row.itemType, 星级: row.rankType, 抽数: row.pityCount, 标记: row.badgeText })),
    })),
  });
}
