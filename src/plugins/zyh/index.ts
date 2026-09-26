import { Context, h, Logger, Schema, type Fragment, type Session } from 'koishi';
import type { CampusAuthServiceLike } from '../../types/campus-auth.js';
import type { NativeFeatureChatServiceLike } from '../../types/native-feature-chat.js';
import '../../types/campus-auth.js';
import '../../types/native-feature-chat.js';
import '../../types/zyh.js';
import { CAMPUS_AUTH_PROVIDER_ZYH, CampusAuthUserError } from '../campus-auth-core/index.js';
import { CampusOwnerError, resolveCampusOwnerIdentity } from '../shared/campus-owner.js';
import { commandText, FeatureCommands } from '../shared/feature-commands.js';
import { ZyhHttpClient } from './client.js';
import { ensureZyhCacheTables, ZyhCache } from './cache.js';
import { ZyhMenuService, type ZyhMenuPuppeteerLike } from './menu.js';
import { ZyhAuthProvider, ZyhService } from './service.js';
import type { ZyhActivity } from './types.js';

export const name = 'zyh';
export const inject = ['campusAuth', 'database', 'nativeFeatureChat', 'puppeteer'] as const;

const logger = new Logger(name);

export interface Config {}

export const Config: Schema<Config> = Schema.object({});

interface ZyhContext {
  campusAuth: CampusAuthServiceLike;
  database: import('../campus-auth-core/index.js').CampusAuthDatabase;
  nativeFeatureChat: NativeFeatureChatServiceLike;
  puppeteer: ZyhMenuPuppeteerLike;
}

export function apply(ctx: Context, _config: Config = {}): void {
  const serviceCtx = ctx as unknown as ZyhContext;
  const client = new ZyhHttpClient();
  ensureZyhCacheTables(ctx);
  const cache = new ZyhCache(serviceCtx.database);
  const service = new ZyhService(serviceCtx.campusAuth, client, cache);
  const menuService = new ZyhMenuService(serviceCtx.puppeteer);
  const unregisterProvider = serviceCtx.campusAuth.registerProvider(new ZyhAuthProvider(client));
  const unregisterLocationActions = serviceCtx.campusAuth.registerLocationActionProvider(service);
  const commands = registerCommands(ctx, serviceCtx, service, menuService);
  const unregisterCapability = serviceCtx.nativeFeatureChat.registerCapability({
    id: 'zyh',
    isRelevant: (session) => commands.mentions(commandText(session)) || shouldExposeZyhCapabilityReference(session),
    buildReference: (session) => buildZyhCapabilityReference(commands.availableIn(session)),
  });
  const unregisterLifecycle = serviceCtx.campusAuth.registerLifecycleListener(async (event) => {
    if (event.providerId === CAMPUS_AUTH_PROVIDER_ZYH) await cache.clearOwner(event.ownerKey);
  });
  provideZyhService(ctx, service);
  ctx.on?.('dispose', () => {
    unregisterProvider();
    unregisterLocationActions();
    unregisterCapability();
    unregisterLifecycle();
  });
}

function provideZyhService(ctx: Context, service: ZyhService): void {
  const provider = ctx as Context & { provide?: (name: string) => void; set?: (name: string, value: unknown) => void };
  if (typeof provider.provide === 'function' && typeof provider.set === 'function') {
    provider.provide('zyh');
    provider.set('zyh', service);
  } else {
    provider.zyh = service;
  }
}

function registerCommands(ctx: Context, services: ZyhContext, service: ZyhService, menuService: ZyhMenuService): FeatureCommands<ZyhCommand> {
  const commands = new FeatureCommands<ZyhCommand>(ctx, async (session, command) => {
    const text = commandText(session);
    try {
      const identity = resolveCampusOwnerIdentity(session);
      if (command.kind === 'menu') {
        await reply(services.nativeFeatureChat, session, command, text, await menuService.queryMenu(identity.qqUserId), '机器人返回了志愿汇功能菜单图片。');
      } else if (command.kind === 'bind') {
        const result = await services.campusAuth.startBinding(identity, CAMPUS_AUTH_PROVIDER_ZYH);
        await reply(services.nativeFeatureChat, session, command, text, [
          h.at(identity.qqUserId),
          h.text(`\n请打开链接完成志愿汇绑定：\n${result.link}\n链接 10 分钟内有效。\n\n网页验证成功后，请回到这里发送“志愿汇确认 <6位确认码>”。`),
        ], '机器人提供了志愿汇一次性绑定链接。', true, false);
      } else if (command.kind === 'confirm_help') {
        await reply(services.nativeFeatureChat, session, command, text, '请发送：志愿汇确认 <6位确认码>。', '机器人说明了志愿汇确认命令。');
      } else if (command.kind === 'confirm') {
        const result = await services.campusAuth.confirmBinding(identity, CAMPUS_AUTH_PROVIDER_ZYH, command.code);
        await reply(services.nativeFeatureChat, session, command, text, `志愿汇绑定完成。绑定方式：${methodLabel(result.method)}。`, '志愿汇绑定完成。', true, false);
      } else if (command.kind === 'status') {
        const status = await services.campusAuth.getStatus(identity.ownerKey, CAMPUS_AUTH_PROVIDER_ZYH);
        const details = status.method ? `${status.status}\n绑定方式：${methodLabel(status.method)}` : status.status;
        await reply(services.nativeFeatureChat, session, command, text, details, '机器人返回了志愿汇绑定状态。', true, false);
      } else if (command.kind === 'unbind') {
        await services.campusAuth.unbind(identity, CAMPUS_AUTH_PROVIDER_ZYH);
        await reply(services.nativeFeatureChat, session, command, text, '志愿汇绑定已解除；二课绑定保持不变。', '志愿汇绑定已解除。');
      } else if (command.kind === 'hours') {
        const result = await service.queryHours(identity);
        const profile = result.data;
        const name = profile.info.nickname || profile.info.real_name || '志愿者';
        await reply(services.nativeFeatureChat, session, command, text, [
          `${name}的志愿时长`,
          `信用时数：${formatNumber(profile.hoursSystem)} 小时`,
          `荣誉时数：${formatNumber(profile.hoursHistory)} 小时`,
          `合计：${formatNumber(profile.hoursTotal)} 小时`,
          `公益益币：${formatNumber(profile.points)}`,
          cacheNotice(result),
        ].filter(Boolean).join('\n'), '机器人返回了志愿时长。');
      } else if (command.kind === 'activities') {
        const result = await service.queryActivities(identity, 1, command.keyword);
        await reply(services.nativeFeatureChat, session, command, text, `${formatActivities('志愿活动', result.data)}${cacheNotice(result, '\n')}`, '机器人返回了志愿活动列表。');
      } else if (command.kind === 'my_activities') {
        const result = await service.queryMyActivities(identity, command.page);
        await reply(services.nativeFeatureChat, session, command, text, `${formatActivities(`我的志愿活动（第 ${command.page} 页）`, result.data)}${cacheNotice(result, '\n')}`, '机器人返回了我的志愿活动。');
      } else if (command.kind === 'records') {
        const result = await service.queryRecords(identity, command.page);
        await reply(services.nativeFeatureChat, session, command, text, `${formatActivities(`志愿记录（第 ${command.page} 页）`, result.data)}${cacheNotice(result, '\n')}`, '机器人返回了已完成志愿活动记录。');
      } else if (command.kind === 'sign_in' || command.kind === 'sign_out') {
        const operation = command.kind === 'sign_in' ? 'sign_in' : 'sign_out';
        const result = await service.startSignAction(identity, operation, command.code);
        await reply(services.nativeFeatureChat, session, command, text,
          `请打开一次性链接，授权手机精确定位并确认${operation === 'sign_in' ? '签到' : '签退'}：\n${result.link}\n链接 5 分钟内有效。`,
          `机器人提供了志愿汇${operation === 'sign_in' ? '签到' : '签退'}定位确认链接。`, true, false);
      } else if (command.kind === 'sign_out_help') {
        await reply(services.nativeFeatureChat, session, command, text, '请发送：志愿汇签退 <签到时使用的6位活动码>。', '机器人说明了志愿汇签退命令。');
      }
    } catch (error) {
      const message = error instanceof CampusAuthUserError || error instanceof CampusOwnerError ? error.message : '志愿汇功能处理失败，请稍后重试。';
      if (!(error instanceof CampusAuthUserError) && !(error instanceof CampusOwnerError)) logger.warn('zyh command failed: %s', error instanceof Error ? error.message : String(error));
      await reply(services.nativeFeatureChat, session, command, text, message, `志愿汇功能未完成：${message}`, false, !['confirm', 'sign_in', 'sign_out'].includes(command.kind));
    }
  });
  const code = (pattern: RegExp) => (value?: string) => value && pattern.test(value) ? value : null;
  const confirmCode = code(/^\d{6}$/);
  const activityCode = code(/^[A-Za-z0-9]{6}$/);
  const page = (value?: string) => value === undefined ? 1 : /^\d+$/.test(value) ? positivePage(value) : null;
  const withPage = <K extends 'records' | 'my_activities'>(kind: K) => (value?: string) => {
    const parsed = page(value);
    return parsed === null ? null : { kind, page: parsed } as ZyhCommand;
  };
  return commands
    .add('志愿汇', '志愿汇功能菜单', () => ({ kind: 'menu' }))
    .add('志愿汇绑定', '绑定志愿汇账号', () => ({ kind: 'bind' }))
    .add('志愿汇确认 [确认码]', '确认志愿汇绑定', (value) => {
      if (value === undefined) return { kind: 'confirm_help' };
      const confirmed = confirmCode(value);
      return confirmed ? { kind: 'confirm', code: confirmed } : null;
    })
    .add('志愿汇状态', '查看志愿汇绑定状态', () => ({ kind: 'status' }))
    .add('志愿汇解绑', '解除志愿汇绑定', () => ({ kind: 'unbind' }))
    .add('志愿时长', '查询志愿时长', () => ({ kind: 'hours' }))
    .add('志愿记录 [页码]', '查询已完成的志愿活动', withPage('records'))
    .add('我的志愿活动 [页码]', '查询我报名的志愿活动', withPage('my_activities'))
    .add('志愿活动 [关键词:text]', '搜索志愿活动', (keyword) => ({ kind: 'activities', keyword }))
    .add('志愿汇签到 <活动码>', '志愿汇定位签到', (value) => {
      const signed = activityCode(value);
      return signed ? { kind: 'sign_in', code: signed } : null;
    })
    .add('志愿汇签退 [活动码]', '志愿汇定位签退', (value) => {
      if (value === undefined) return { kind: 'sign_out_help' };
      const signed = activityCode(value);
      return signed ? { kind: 'sign_out', code: signed } : null;
    });
}

function cacheNotice(result: { source: string; fetchedAt: number }, prefix = ''): string {
  if (result.source !== 'database') return '';
  return `${prefix}网络请求失败，以上为 ${new Date(result.fetchedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })} 抓取的历史数据。`;
}

type ZyhCommand =
  | { kind: 'menu' }
  | { kind: 'bind' }
  | { kind: 'confirm_help' }
  | { kind: 'confirm'; code: string }
  | { kind: 'status' }
  | { kind: 'unbind' }
  | { kind: 'hours' }
  | { kind: 'records'; page: number }
  | { kind: 'activities'; keyword?: string }
  | { kind: 'my_activities'; page: number }
  | { kind: 'sign_in'; code: string }
  | { kind: 'sign_out_help' }
  | { kind: 'sign_out'; code: string };

function formatActivities(title: string, rows: ZyhActivity[]): string {
  if (!rows.length) return `${title}\n暂无记录。`;
  return [title, ...rows.map((row, index) => {
    const time = row.recruitFinishTime ? new Date(row.recruitFinishTime).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '';
    const meta = [row.departmentName, row.city || row.county, time, row.isFinished ? '已结束' : row.statusText].filter(Boolean).join('｜');
    return `${index + 1}. ${row.title}${meta ? `\n   ${meta}` : ''}`;
  })].join('\n');
}

function methodLabel(method: string): string {
  return ({
    managed_credentials: '托管账号登录（支持自动续期）',
    session_credentials: '单次账号登录',
    session_import: '导入现有会话',
  } as Record<string, string>)[method] ?? method;
}

function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/\.0+$/, '');
}

function positivePage(value?: string): number {
  const parsed = Number(value ?? '1');
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 100 ? parsed : 1;
}

function buildZyhCapabilityReference(enabled: boolean): string {
  return [
    `志愿汇功能（当前会话${enabled ? '可用' : '未启用'}）：`,
    '- 总入口：“志愿汇”。',
    '- 账号：“志愿汇绑定”、“志愿汇确认 <6位确认码>”、“志愿汇状态”、“志愿汇解绑”。',
    '- 查询：“志愿时长”、“志愿记录 [页码]”、“志愿活动 [关键词]”、“我的志愿活动 [页码]”。',
    '- 签到：“志愿汇签到 <6位活动码>”、“志愿汇签退 <同一活动码>”；私聊和控制台已启用的群聊均可使用，通过手机定位校验活动范围。',
  ].join('\n');
}

const ZYH_USAGE_TOPIC_PATTERN = /(?:志愿汇|志愿时长|志愿记录|志愿活动|我的志愿活动)/;
const ZYH_USAGE_INTENT_PATTERN = /(?:(?:怎么|如何|怎样|咋).{0,4}(?:查|看|用)|查询|查看|使用|发送|输入|命令|格式|入口|菜单|功能|失败|报错)/;

export function shouldExposeZyhCapabilityReference(session: Session): boolean {
  const text = commandText(session);
  if (!text) return false;
  if (/^志愿汇确认\d{6}$/.test(text)) return true;
  return ZYH_USAGE_TOPIC_PATTERN.test(text) && ZYH_USAGE_INTENT_PATTERN.test(text);
}

async function reply(
  nativeFeatureChat: NativeFeatureChatServiceLike,
  session: Session,
  command: ZyhCommand,
  text: string,
  content: Fragment,
  summary: string,
  success = true,
  includeReplyPayload = true,
): Promise<void> {
  await nativeFeatureChat.sendReply(session, {
    featureId: 'zyh',
    commandId: command.kind,
    userText: command.kind === 'confirm'
      ? '志愿汇确认 <确认码已隐藏>'
      : command.kind === 'sign_in'
        ? '志愿汇签到 <活动码已隐藏>'
        : command.kind === 'sign_out' ? '志愿汇签退 <活动码已隐藏>' : text,
    reply: content,
    summary,
    success,
    includeReplyPayload,
  });
}

export { ZyhService } from './service.js';
