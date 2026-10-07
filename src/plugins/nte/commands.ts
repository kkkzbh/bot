import type { NteQueryKind } from './contracts.js';
import type { NteSubscriptionKind } from './automation.js';

export type NteCommand =
  | { kind: 'menu' | 'bind' | 'account' | 'unbind' | 'sign' | 'subscription_status' | 'teams' | 'calendar' | 'materials'; args?: string[] }
  | { kind: 'confirm' | 'switch'; value: string }
  | { kind: 'query'; query: NteQueryKind; page: number; selector?: string; variant?: 'status' | 'profile' }
  | { kind: 'news'; id?: string }
  | { kind: 'codes'; all: boolean }
  | { kind: 'subscription'; subscription: NteSubscriptionKind; enabled: boolean; threshold?: number }
  | { kind: 'reminder_destination'; target?: 'private' | 'group' }
  | { kind: 'invalid'; message: string };

export const NTE_MENU_ITEMS = [
  { command: '异环绑定 / 异环账号 / 异环解绑', description: '绑定塔吉多账号，查看与解除关联' },
  { command: '异环切换 <UID>', description: '切换已验证的游戏角色' },
  { command: '异环状态 / 异环卡片', description: '双体力、活跃度、周本与账号总览' },
  { command: '异环签到 / 异环签到日历', description: '社区与游戏签到，查看奖励' },
  { command: '异环角色 [页码] / 异环面板 <角色>', description: '查看人物、属性、弧盘和空幕' },
  { command: '异环抽卡统计', description: '各卡池统计与 S 级获取记录' },
  { command: '异环探索 / 异环成就 [页码]', description: '区域与成就分类进度' },
  { command: '异环载具 / 异环房产 [页码]', description: '车辆、房产及收藏' },
  { command: '异环公告 [编号] / 异环兑换码 [全部]', description: '官方资讯与有来源的兑换码' },
  { command: '异环配队 [角色] / 异环日历', description: '官方配队资料与活动时间' },
  { command: '异环养成 <角色> <当前等级> <目标等级>', description: '计算角色升级所需材料' },
  { command: '异环自动签到 <开启/关闭>', description: '每天为当前绑定角色签到，结果按提醒设置发送' },
  { command: '异环体力提醒 <开启/关闭> [百分比]', description: '达到阈值提醒，默认 90%' },
  { command: '异环提醒 [私聊/本群]', description: '查看或切换个人提醒发送位置，默认私聊' },
  { command: '异环订阅 / 异环取消订阅 <公告/兑换码>', description: '订阅新消息，群订阅由管理员设置' },
  { command: '异环订阅状态', description: '查看订阅、运行结果与发送异常' },
];

export function pageArgument(value?: string): number | null {
  if (value === undefined) return 1;
  return /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
}
export function toggleArgument(value?: string): boolean | null {
  if (value === '开启') return true;
  if (value === '关闭') return false;
  return null;
}
export function publicSubscription(value?: string): 'news' | 'codes' | null {
  if (value === '公告') return 'news';
  if (value === '兑换码') return 'codes';
  return null;
}
export function queryCommand(query: NteQueryKind, page?: string): NteCommand {
  const number = pageArgument(page);
  return number === null ? { kind: 'invalid', message: '页码需为正整数。' } : { kind: 'query', query, page: number };
}
