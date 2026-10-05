import { featureReply, featureFailure } from '../../shared/feature-reply.js';
import { Context, h, Logger, Schema, type Fragment } from 'koishi';
import type { CampusAuthServiceLike } from '../../types/campus-auth.js';
import type { NativeFeatureChatServiceLike } from '../../types/native-feature-chat.js';
import '../../types/campus-auth.js';
import '../../types/hbu-second-class.js';
import '../../types/native-feature-chat.js';
import {
  CAMPUS_AUTH_PROVIDER_SECOND_CLASS,
  CampusAuthUserError,
} from '../campus-auth-core/index.js';
import { CampusOwnerError, resolveCampusOwnerIdentity } from '../../shared/campus-owner.js';
import { FeatureCommands, unhandledFeatureCommand } from '../../shared/feature-commands.js';
import { ensureSecondClassCacheTables, SecondClassCache } from './cache.js';
import { SecondClassHttpClient } from './client.js';
import { HbuSecondClassMenuService, type HbuSecondClassMenuPuppeteerLike } from './menu.js';
import { ensureSecondClassReauthTable, SecondClassReauthStore } from './reauth-store.js';
import {
  renderSecondClassCredits,
  renderSecondClassRadar,
  renderSecondClassTranscript,
  type SecondClassPuppeteerLike,
} from './render.js';
import {
  HbuSecondClassAuthProvider,
  HbuSecondClassService,
  SecondClassReauthRequiredError,
  type SecondClassReauthPrompt,
} from './service.js';
import type { SecondClassCaptcha, SecondClassPage } from './types.js';

export const name = 'hbu-second-class';
export const inject = ['campusAuth', 'database', 'nativeFeatureChat', 'puppeteer'] as const;

const logger = new Logger(name);

export interface Config {}

export const Config: Schema<Config> = Schema.object({});

interface SecondClassContext {
  campusAuth: CampusAuthServiceLike;
  database: import('../campus-auth-core/index.js').CampusAuthDatabase;
  nativeFeatureChat: NativeFeatureChatServiceLike;
  puppeteer: SecondClassPuppeteerLike & HbuSecondClassMenuPuppeteerLike;
}

export function apply(ctx: Context, _config: Config = {}): void {
  const services = ctx as unknown as SecondClassContext;
  ensureSecondClassCacheTables(ctx);
  ensureSecondClassReauthTable(ctx);
  const cache = new SecondClassCache(services.database);
  const reauthStore = new SecondClassReauthStore(services.database);
  const client = new SecondClassHttpClient();
  const service = new HbuSecondClassService(services.campusAuth, client, cache, reauthStore);
  const menuService = new HbuSecondClassMenuService(services.puppeteer);
  const unregisterProvider = services.campusAuth.registerProvider(new HbuSecondClassAuthProvider(client));
  const unregisterLocationActions = services.campusAuth.registerLocationActionProvider(service);
  registerCommands(ctx, services, service, menuService);
  const unregisterLifecycle = services.campusAuth.registerLifecycleListener(async (event) => {
    if (event.providerId === CAMPUS_AUTH_PROVIDER_SECOND_CLASS || event.derivedProviderIds.includes(CAMPUS_AUTH_PROVIDER_SECOND_CLASS)) {
      await cache.clearOwner(event.ownerKey);
      await reauthStore.clearOwner(event.ownerKey);
    }
  });
  provideService(ctx, service);
  ctx.on?.('dispose', () => {
    unregisterProvider();
    unregisterLocationActions();
    unregisterLifecycle();
  });
}

function provideService(ctx: Context, service: HbuSecondClassService): void {
  const provider = ctx as Context & { provide?: (name: string) => void; set?: (name: string, value: unknown) => void };
  if (typeof provider.provide === 'function' && typeof provider.set === 'function') {
    provider.provide('hbuSecondClass');
    provider.set('hbuSecondClass', service);
  } else {
    provider.hbuSecondClass = service;
  }
}

function registerCommands(ctx: Context, services: SecondClassContext, service: HbuSecondClassService, menuService: HbuSecondClassMenuService): FeatureCommands<SecondClassCommand> {
  const commands = new FeatureCommands<SecondClassCommand>(ctx, {
    id: 'hbu-second-class', title: '二课', description: '河北大学第二课堂学分、成绩单、雷达图、活动与签到。',
    commandId: command => command.kind,
    reference: session => buildCapabilityReference(ctx.filter(session)),
    requestText: (command, text) => command.kind === 'confirm' ? '二课确认 <确认码已隐藏>' : command.kind === 'reauth_submit' ? '二课验证 <验证码已隐藏>' : command.kind === 'sign_in' ? '二课签到 <签到码已隐藏>' : command.kind === 'sign_out' ? '二课签退 <签到码已隐藏>' : text,
    contextText: (command, text) => 'code' in command ? text.replaceAll(command.code, '<验证码或活动码已隐藏>') : text,
  }, async (session, command) => {
    try {
      const identity = resolveCampusOwnerIdentity(session);
      if (command.kind === 'menu') {
        return await menuService.queryMenu(identity.qqUserId);
      } else if (command.kind === 'bind') {
        const result = await services.campusAuth.startBinding(identity, CAMPUS_AUTH_PROVIDER_SECOND_CLASS);
        return featureReply([
          h.at(identity.qqUserId),
          h.text(`\n请打开链接完成二课绑定：\n${result.link}\n链接 10 分钟内有效。\n\n网页验证成功后，请回到这里发送“二课确认 <6位确认码>”。`),
        ], '已发送二课绑定链接，10 分钟内有效。网页验证成功后，回到聊天发送：二课确认 <6位确认码>。');
      } else if (command.kind === 'confirm_help') {
        return '请发送：二课确认 <6位确认码>。';
      } else if (command.kind === 'confirm') {
        const result = await services.campusAuth.confirmBinding(identity, CAMPUS_AUTH_PROVIDER_SECOND_CLASS, command.code);
        return `二课绑定完成。绑定方式：${methodLabel(result.method)}。`;
      } else if (command.kind === 'status') {
        const status = await service.getBindingStatus(identity);
        const details = status.method ? `${status.status}\n绑定方式：${methodLabel(status.method)}` : status.status;
        return details;
      } else if (command.kind === 'unbind') {
        await services.campusAuth.unbind(identity, CAMPUS_AUTH_PROVIDER_SECOND_CLASS);
        return '二课绑定及二课历史缓存已清理；志愿汇绑定保持不变。';
      } else if (command.kind === 'reauth_request') {
        const required = await service.beginReauth(identity);
        return featureFailure(featureReply(buildSecondClassReauthReply(identity.qqUserId, required), '已发送二课续登验证码图片，请在有效期内发送：二课验证 <验证码>。'));
      } else if (command.kind === 'reauth_submit') {
        await service.completeReauth(identity, command.code);
        return featureReply('二课续登成功，请重新发送原查询命令。', '二课验证码验证成功，登录态已续期。');
      } else if (command.kind === 'credits') {
        const result = await service.queryCredits(identity);
        const image = await renderSecondClassCredits(services.puppeteer, result.data);
        return featureReply([...h.normalize(image.reply), h.text(cacheNotice(result))], [image.contextText, cacheNotice(result)].filter(Boolean).join('\n'));
      } else if (command.kind === 'transcript') {
        const result = await service.queryTranscript(identity, command.semester);
        const image = await renderSecondClassTranscript(services.puppeteer, result.data, command.semester);
        return featureReply([...h.normalize(image.reply), h.text(cacheNotice(result))], [image.contextText, cacheNotice(result)].filter(Boolean).join('\n'));
      } else if (command.kind === 'radar') {
        const result = await service.queryRadar(identity);
        const image = await renderSecondClassRadar(services.puppeteer, result.data);
        return featureReply([...h.normalize(image.reply), h.text(cacheNotice(result))], [image.contextText, cacheNotice(result)].filter(Boolean).join('\n'));
      } else if (command.kind === 'activities') {
        const result = await service.queryActivities(identity);
        return `${formatPage('二课活动', result.data)}${cacheNotice(result)}`;
      } else if (command.kind === 'records') {
        const result = await service.queryRecords(identity);
        return `${formatPage('二课学分记录', result.data)}${cacheNotice(result)}`;
      } else if (command.kind === 'sign_in' || command.kind === 'sign_out') {
        const operation = command.kind === 'sign_in' ? 'sign_in' : 'sign_out';
        const result = await service.signWithCode(identity, operation, command.code);
        const content = result.locationLink
          ? `请打开一次性链接，授权手机定位并确认${operation === 'sign_in' ? '签到' : '签退'}：\n${result.locationLink}\n链接 5 分钟内有效。`
          : result.message ?? '二课操作已完成。';
        return featureReply(content, `机器人已处理二课${operation === 'sign_in' ? '签到' : '签退'}。`);
      }
    } catch (error) {
      if (error instanceof SecondClassReauthRequiredError) {
        const identity = resolveCampusOwnerIdentity(session);
        return featureFailure(featureReply(buildSecondClassReauthReply(identity.qqUserId, error.prompt), '已发送二课续登验证码图片，请在有效期内发送：二课验证 <验证码>。'));
      }
      const message = error instanceof CampusAuthUserError || error instanceof CampusOwnerError ? error.message : '二课功能处理失败，请稍后重试。';
      if (!(error instanceof CampusAuthUserError) && !(error instanceof CampusOwnerError)) logger.warn('second-class command failed: %s', error instanceof Error ? error.message : String(error));
      return featureFailure(featureReply(message, `二课功能未完成：${message}`));
    }
    return unhandledFeatureCommand(command);
  });
  const matching = (pattern: RegExp) => (value?: string) => value && pattern.test(value) ? value : null;
  const sixDigits = matching(/^\d{6}$/);
  const reauthCode = matching(/^[A-Za-z0-9]{1,16}$/);
  return commands
    .add('二课', '二课功能菜单', () => ({ kind: 'menu' }))
    .add('二课绑定', '绑定二课账号', () => ({ kind: 'bind' }))
    .add('二课确认 [确认码]', '确认二课绑定', (value) => {
      if (value === undefined) return { kind: 'confirm_help' };
      const code = sixDigits(value);
      return code ? { kind: 'confirm', code } : null;
    })
    .add('二课状态', '查看二课绑定状态', () => ({ kind: 'status' }))
    .add('二课解绑', '解除二课绑定', () => ({ kind: 'unbind' }))
    .add('二课验证 [验证码]', '获取或提交二课续登验证码', (value) => {
      if (value === undefined) return { kind: 'reauth_request' };
      const code = reauthCode(value);
      return code ? { kind: 'reauth_submit', code } : null;
    })
    .add('二课学分', '查看二课学分明细', () => ({ kind: 'credits' }))
    .add('二课成绩单 [学期]', '查看二课成绩单', (semester) => ({ kind: 'transcript', semester }))
    .add('二课雷达', '查看二课雷达图', () => ({ kind: 'radar' }))
    .add('二课活动', '查看二课活动', () => ({ kind: 'activities' }))
    .add('二课记录', '查看二课学分记录', () => ({ kind: 'records' }))
    .add('二课签到 <签到码>', '二课签到', (value) => {
      const code = sixDigits(value);
      return code ? { kind: 'sign_in', code } : null;
    })
    .add('二课签退 <签到码>', '二课签退', (value) => {
      const code = sixDigits(value);
      return code ? { kind: 'sign_out', code } : null;
    });
}

type SecondClassCommand =
  | { kind: 'menu' }
  | { kind: 'bind' }
  | { kind: 'confirm_help' }
  | { kind: 'confirm'; code: string }
  | { kind: 'status' }
  | { kind: 'unbind' }
  | { kind: 'reauth_request' }
  | { kind: 'reauth_submit'; code: string }
  | { kind: 'credits' }
  | { kind: 'transcript'; semester?: string }
  | { kind: 'radar' }
  | { kind: 'activities' }
  | { kind: 'records' }
  | { kind: 'sign_in'; code: string }
  | { kind: 'sign_out'; code: string };

function formatPage(title: string, page: SecondClassPage): string {
  if (!page.rows.length) return `${title}\n暂无记录。`;
  return [title, ...page.rows.map((row, index) => {
    const name = firstText(row, ['activityName', 'projectName', 'name', 'title', 'creditTypeName']) || '未命名记录';
    const meta = [
      firstText(row, ['semesterName', 'yearSemester', 'categoryName', 'statusName']),
      firstText(row, ['creditScore', 'score', 'actualCreditScore']) ? `学分 ${firstText(row, ['creditScore', 'score', 'actualCreditScore'])}` : '',
      firstText(row, ['startTime', 'createTime', 'activityTime']),
    ].filter(Boolean).join('｜');
    return `${index + 1}. ${name}${meta ? `\n   ${meta}` : ''}`;
  })].join('\n');
}

function cacheNotice(result: { source: string; fetchedAt: number }): string {
  if (result.source !== 'database') return '';
  return `\n网络请求失败，以上为 ${new Date(result.fetchedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })} 抓取的历史数据。`;
}

function methodLabel(method: string): string {
  return ({
    managed_credentials: '托管二课账号登录',
    direct_credentials: '二课账号登录',
    token_import: '导入二课 Token',
  } as Record<string, string>)[method] ?? method;
}

function firstText(record: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = textValue(record[key]);
    if (value) return value;
  }
  return '';
}

function textValue(value: unknown): string {
  return value == null || typeof value === 'object' ? '' : String(value).trim();
}

function buildCapabilityReference(enabled: boolean): string {
  return [
    `河北大学二课功能（当前会话${enabled ? '可用' : '未启用'}）：`,
    '- 总入口：“二课”。',
    '- 账号：“二课绑定”、“二课确认 <6位确认码>”、“二课状态”、“二课解绑”。',
    '- 续登：“二课验证”获取验证码图片，“二课验证 <验证码>”提交。',
    '- 查询：“二课学分”、“二课成绩单 [学期]”、“二课雷达”、“二课活动”、“二课记录”。',
    '- 签到：“二课签到 <6位签到码>”、“二课签退 <6位签到码>”；私聊和控制台已启用的群聊均可使用，定位活动会返回一次性确认链接。',
  ].join('\n');
}

export function buildSecondClassReauthReply(qqUserId: string, prompt: SecondClassReauthPrompt, now = Date.now()): Fragment {
  const minutes = Math.max(1, Math.ceil((prompt.expiresAt - now) / 60_000));
  return [
    h.at(qqUserId),
    h.text(`\n${prompt.message}\n`),
    secondClassCaptchaImage(prompt.captcha),
    h.text(`\n请在 ${minutes} 分钟内回复：二课验证 <验证码>`),
  ];
}

export function secondClassCaptchaImage(captcha: SecondClassCaptcha): ReturnType<typeof h.image> {
  const matched = captcha.imageDataUrl.match(/^data:(image\/[A-Za-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/);
  if (!matched?.[1] || !matched[2]) throw new Error('second-class captcha is not a valid base64 image data URL.');
  return h.image(Buffer.from(matched[2], 'base64'), matched[1]);
}
