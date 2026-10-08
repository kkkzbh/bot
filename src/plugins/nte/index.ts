import { join, resolve } from 'node:path';
import { Context, h, Schema, type Session } from 'koishi';
import '../../types/native-feature-chat.js';
import { FeatureCommands, commandDelivery, type FeatureCommandResult } from '../../shared/feature-commands.js';
import { featureFailure, featureReply, featureText } from '../../shared/feature-reply.js';
import type { FeatureMenuPuppeteerLike } from '../../shared/feature-menu.js';
import { NteService } from './service.js';
import { NteContentService } from './content.js';
import { NteMaterialPlanner } from './materials.js';
import { NteRenderer, type NteRenderedCard } from './render.js';
import { registerNteRoutes } from './routes.js';
import { errorDiagnostic, safeError } from './errors.js';
import { NTE_MENU_ITEMS, publicSubscription, queryCommand, toggleArgument, type NteCommand } from './commands.js';
import { NteAutomation, NTE_SUBSCRIPTION_LABELS, formatDate, formatSignResults, privateDestination, type NteDestination } from './automation.js';
import type { NteRole } from './contracts.js';
import { NteAssetCache } from './assets.js';

export const name = 'nte';
export const inject = ['server', 'database', 'puppeteer', 'nativeFeatureChat'] as const;

export interface Config {
  publicBaseUrl: string;
  bindPath: string;
  kekPath: string;
  cacheDir: string;
  appVersion: string;
  bindTtlMs: number;
  requestIntervalMs: number;
  cacheTtlMs: number;
  pollIntervalMs: number;
  autoSignCron: string;
  timezone: string;
  thirdPartyCodesEnabled: boolean;
}
export const Config: Schema<Config> = Schema.object({
  publicBaseUrl: Schema.string().default('http://127.0.0.1:5140').description('绑定页面的公开访问地址。'),
  bindPath: Schema.string().default('/nte/bind').description('绑定页面路径。'),
  kekPath: Schema.string().default('./.runtime/nte/credential-kek.key').description('账号凭据加密密钥文件。'),
  cacheDir: Schema.string().default('./.runtime/nte/cache').description('图片和公开资料缓存目录。'),
  appVersion: Schema.string().default('1.2.7').description('塔吉多客户端版本。'),
  bindTtlMs: Schema.number().min(60_000).max(1_800_000).default(600_000).description('绑定链接有效时间（毫秒）。'),
  requestIntervalMs: Schema.number().min(100).max(60_000).default(1000).description('上游请求最短间隔（毫秒）。'),
  cacheTtlMs: Schema.number().min(60_000).max(86_400_000).default(300_000).description('公开资料缓存时间（毫秒）。'),
  pollIntervalMs: Schema.number().min(60_000).max(3_600_000).default(300_000).description('订阅检查间隔（毫秒）。'),
  autoSignCron: Schema.string().default('10 9 * * *').description('自动签到时间（Cron）。'),
  timezone: Schema.string().default('Asia/Shanghai').description('自动签到时区。'),
  thirdPartyCodesEnabled: Schema.boolean().default(false).description('同时查询第三方兑换码候选源，其有效性单独标记，源不可用时报告查询失败。'),
});

export function apply(ctx: Context, config: Config): void {
  const base = new URL(config.publicBaseUrl);
  if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password || base.search || base.hash || base.pathname !== '/') {
    throw new Error('异环 publicBaseUrl 必须是完整的 HTTP(S) 来源地址。');
  }
  if (base.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)) throw new Error('异环公开绑定地址需要使用 HTTPS。');
  if (!/^\/[a-zA-Z0-9/_-]+$/.test(config.bindPath) || config.bindPath.endsWith('/')) throw new Error('异环绑定路径格式无效。');
  const root = ctx.baseDir;
  const cacheDir = resolve(root, config.cacheDir);
  const service = new NteService(ctx, { ...config, publicBaseUrl: base.origin, kekPath: resolve(root, config.kekPath) });
  const content = new NteContentService({ cacheDir: join(cacheDir, 'content'), cacheTtlMs: config.cacheTtlMs, requestIntervalMs: config.requestIntervalMs, includeThirdPartyCodes: config.thirdPartyCodesEnabled });
  const materials = new NteMaterialPlanner();
  const renderer = new NteRenderer(ctx.puppeteer as FeatureMenuPuppeteerLike, { cacheDir: join(cacheDir, 'images') });
  const teamImages = new NteAssetCache({ cacheDir: join(cacheDir, 'images', 'original'), logger: ctx.logger('nte') });
  const botFor = (destination: NteDestination) => ctx.bots.find(bot => bot.platform === destination.platform && bot.selfId === destination.selfId);
  const automation = new NteAutomation(ctx, service, content, {
    pollIntervalMs: config.pollIntervalMs, autoSignCron: config.autoSignCron, timezone: config.timezone,
    available: destination => {
      const bot = botFor(destination);
      if (!bot || !bot.isActive) return false;
      const session = bot.session({ type: 'message', user: { id: destination.userId },
        channel: { id: destination.channelId, type: destination.isDirect ? 1 : 0 },
        ...(destination.guildId ? { guild: { id: destination.guildId } } : {}) });
      return ctx.filter(session);
    },
    deliver: async (destination, text) => {
      const bot = botFor(destination);
      if (!bot) throw new Error('机器人当前不可用。');
      const message = !destination.isDirect && (destination.kind === 'auto_sign' || destination.kind === 'stamina')
        ? [h.at(destination.userId), h.text(`\n${text}`)] : h.text(text);
      const ids = destination.isDirect ? await bot.sendPrivateMessage(destination.userId, h.text(text))
        : await bot.sendMessage(destination.channelId, message, destination.guildId || undefined);
      if (!ids.length) throw new Error('平台未返回消息发送回执。');
    },
  });
  registerNteRoutes(ctx, service, { bindPath: config.bindPath, publicBaseUrl: base.origin });

  const commands = new FeatureCommands<NteCommand>(ctx, {
    id: 'nte', title: '异环', description: '异环账号绑定、状态、角色、抽卡统计、公开资料与订阅提醒。',
    commandId: command => command.kind === 'query' ? command.query : command.kind,
    reference: () => NTE_MENU_ITEMS.map(item => `${item.command}：${item.description}`).join('\n')
      + '\n账号短信验证仅在绑定网页完成。抽卡统计仅包含上游汇总及 S 级记录，无法据此计算当前保底。',
    requestText: (command, text) => command.kind === 'confirm' || /^异环确认(?:\s|$)/.test(text) ? '异环确认 <确认码>' : text,
    preserveLines: true,
  }, async (session, command) => {
    try { return await handle(session, command); }
    catch (error) {
      const message = safeError(error);
      ctx.logger('nte').warn('操作失败 command=%s reason=%s', command.kind, errorDiagnostic(error));
      return featureFailure(message);
    }
  });

  async function handle(session: Session, command: NteCommand): Promise<FeatureCommandResult> {
    const ownerKey = `${session.platform}:${session.userId}`;
    const destination = destinationFor(session);
    switch (command.kind) {
      case 'invalid': return featureFailure(command.message);
      case 'menu': return card(await renderer.menu(NTE_MENU_ITEMS));
      case 'bind': {
        const result = await service.startBinding(ownerKey);
        return featureReply(h.text(`请打开链接验证塔吉多账号并选择游戏角色：\n${result.url}\n有效期至 ${formatDate(result.expiresAt)}。\n页面显示确认码后，用领取链接的 QQ 账号发送“异环确认 <确认码>”${session.isDirect ? '' : '（群聊需 @机器人）'}。\n确认后立即签到，并开启每日自动签到。`), '已在当前会话发送异环绑定链接；用户需在网页验证，并用领取链接的 QQ 账号提交确认码。确认后立即签到并开启每日自动签到。');
      }
      case 'confirm': {
        const account = await service.confirm(ownerKey, command.value);
        const confirmed = `异环绑定完成：${roleLabel(account.role)}`;
        try {
          const results = await automation.signAfterBinding(destination);
          const target = await automation.reminderDestination(destination);
          const reply = featureText(`${confirmed}\n已开启每日自动签到，后续结果发送到${destinationLabel(target, destination)}。\n${formatSignResults(results)}`);
          return results.some(result => result.status === 'failed') ? featureFailure(reply) : reply;
        } catch (error) {
          ctx.logger('nte').warn('绑定后自动签到初始化失败：%s', errorDiagnostic(error));
          return featureFailure(`${confirmed}\n自动签到初始化失败：${safeError(error)}`);
        }
      }
      case 'account': {
        const account = await service.getAccount(ownerKey);
        if (!account) return '尚未绑定异环账号，请发送“异环绑定”。';
        return ['已绑定角色', ...account.roles.map(role => `${role.uid === account.role.uid ? '当前 · ' : ''}${roleLabel(role)}`), '发送“异环切换 <UID>”切换角色。'].join('\n');
      }
      case 'switch': {
        const account = await service.switchRole(ownerKey, command.value);
        return `当前角色：${roleLabel(account.role)}`;
      }
      case 'unbind':
        await automation.removeAccountTasks(ownerKey);
        await service.unbind(ownerKey);
        return '异环账号已解绑，自动签到与体力提醒已关闭。';
      case 'query': return card(await renderer.query(await service.query(ownerKey, command.query), {
        page: command.selector === undefined ? command.page : undefined, selector: command.selector, variant: command.variant,
      }));
      case 'sign': {
        const results = await service.sign(ownerKey);
        const reply = featureText(formatSignResults(results));
        return results.some(result => result.status === 'failed') ? featureFailure(reply) : reply;
      }
      case 'news': {
        if (command.id) {
          const item = await content.announcement(command.id);
          const result = card(await renderer.summary(item.title, [item.text.length > 1800 ? `${item.text.slice(0, 1800)}\n…完整公告见来源链接` : item.text, `发布于 ${formatDate(item.publishedAt)}`], { images: item.images.slice(0, 3) }));
          return commandDelivery(async send => { await send(result); await send(`官方原文：${item.url}`); });
        }
        const items = await content.announcements();
        return card(await renderer.summary('异环公告', items.slice(0, 12).map(item => `${item.id} · ${item.title}\n${formatDate(item.publishedAt)}`), { subtitle: '发送“异环公告 <编号>”查看内容与来源' }));
      }
      case 'codes': {
        const items = (await content.codes()).filter(item => command.all || item.status !== 'expired');
        if (!items.length) return '当前没有发现可用或待核实的异环兑换码。';
        const lines = items.map(item => `${item.code} · ${item.status === 'announced' ? '官方公布' : item.status === 'expired' ? '已过期' : '有效性待核实'}\n${item.rewards || '奖励未注明'}\n${item.expiresAt === null ? '截止时间未确认' : `截止 ${formatDate(item.expiresAt)}`}\n${item.sourceUrl}`);
        return { ...featureText(`异环兑换码 · 国服\n${lines.join('\n\n')}\n请在游戏内兑换；官方公布状态不代表已为当前账号试兑。`), textCopies: items.filter(item => item.status !== 'expired').map(item => item.code) };
      }
      case 'teams': {
        const items = await content.teams(command.args?.[0]);
        if (!items.length) return '没有找到对应的官方配队资料。';
        if (!command.args?.[0]) return card(await renderer.summary('异环配队资料', items.map(item => item.name), { subtitle: '发送“异环配队 <角色>”查看官方配队图' }));
        const result = card(await renderer.summary(items.map(item => item.name).join(' / '), items.map(item => item.description)));
        const images = await teamImages.loadMany(items.flatMap(item => item.images).slice(0, 6));
        return commandDelivery(async send => {
          await send(result);
          for (const image of images.values()) {
            if (image.ok) await send(featureReply(h.image(image.dataUri), `${items.map(item => item.name).join('、')}的官方配队资料图。`));
            else await send(featureFailure(`配队资料图片读取失败：${image.failure.message}。`));
          }
        });
      }
      case 'calendar': {
        const now = Date.now();
        const items = (await content.calendar()).filter(item => item.endsAt === null || item.endsAt >= now);
        if (!items.length) return '当前资料源没有列出进行中或即将开始的活动。';
        return card(await renderer.summary('异环活动日历', items.map(item => `${item.title}\n${item.startsAt === null ? '开始时间未注明' : formatDate(item.startsAt)} → ${item.endsAt === null ? '结束时间未注明' : formatDate(item.endsAt)}\n${item.sourceUrl}`)));
      }
      case 'materials': {
        const [character, from, to] = command.args ?? [];
        if (!character || !from || !to) {
          const items = await materials.listCharacters();
          return `发送“异环养成 <角色> <当前等级> <目标等级>”。\n支持角色：${items.map(item => item.name).join('、')}`;
        }
        if (!/^\d+$/.test(from) || !/^\d+$/.test(to)) return featureFailure('当前等级和目标等级需为整数。');
        const plan = await materials.plan(character, Number(from), Number(to));
        return card(await renderer.summary(`${plan.characterName} · ${plan.fromLevel} → ${plan.toLevel}`, [
          ...plan.costs.map(item => `${item.name} × ${item.quantity.toLocaleString('zh-CN')}`), plan.description,
          `资料版本 ${plan.version}`, plan.sourceUrl,
        ]));
      }
      case 'subscription': {
        const isPublic = command.subscription === 'news' || command.subscription === 'codes';
        if (isPublic && !session.isDirect && !await canManageGroup(session)) return featureFailure('群公告与兑换码订阅由群主或管理员设置。');
        await automation.set(destination, command.subscription, command.enabled, command.threshold);
        const target = !isPublic ? await automation.reminderDestination(destination) : destination;
        return `${NTE_SUBSCRIPTION_LABELS[command.subscription]}已${command.enabled ? '开启' : '关闭'}${command.enabled && !isPublic ? `，结果发送到${destinationLabel(target, destination)}` : ''}${command.enabled && command.subscription === 'stamina' ? `，阈值 ${command.threshold ?? 90}%` : ''}。`;
      }
      case 'reminder_destination': {
        if (command.target === 'group' && session.isDirect) return featureFailure('请在目标群 @机器人发送“异环提醒 本群”。');
        if (command.target) {
          const target = command.target === 'private' ? privateDestination(destination) : destination;
          await automation.setReminderDestination(target);
          return `个人提醒已设为${destinationLabel(target, destination)}（自动签到结果、体力提醒）。`;
        }
        return `个人提醒发送到${destinationLabel(await automation.reminderDestination(destination), destination)}。\n发送“异环提醒 私聊”或在目标群发送“异环提醒 本群”切换。`;
      }
      case 'subscription_status': {
        const rows = await automation.list(destination);
        const route = `个人提醒位置：${destinationLabel(await automation.reminderDestination(destination), destination)}`;
        if (!rows.length) return `${route}\n暂无异环订阅。发送“异环”查看可开启的提醒。`;
        const failures = await automation.failures(rows.map(row => row.id));
        return [route, ...rows.map(row => `${NTE_SUBSCRIPTION_LABELS[row.kind]} · ${row.enabled ? '开启' : '关闭'} · ${destinationLabel(row, destination)}${row.kind === 'stamina' ? ` · ${row.state.threshold ?? 90}%` : ''}${row.lastError ? `\n最近错误：${row.lastError}` : ''}`),
          ...failures.map(event => `发送结果未确认（${formatDate(event.createdAt)}）：${event.error || '发送过程中服务停止'}\n${event.message}`),
        ].join('\n\n');
      }
    }
  }

  registerCommands(commands);
  let disposed = false;
  let polling = false;
  const poll = async () => {
    if (polling || disposed) return;
    polling = true;
    try { await service.maintain(); await automation.tick(); }
    catch (error) { ctx.logger('nte').warn('订阅检查失败：%s', safeError(error)); }
    finally { polling = false; }
  };
  ctx.on('ready', () => { ctx.setInterval(() => { void poll(); }, config.pollIntervalMs); void poll(); });
  ctx.on('dispose', async () => {
    disposed = true;
    await automation.stop();
    await service.dispose();
    await content.dispose();
  });
}

function card(result: NteRenderedCard) { return featureReply(h.image(result.image, 'image/png'), result.contextText); }
function roleLabel(role: NteRole): string { return `${role.nickname} · ${role.uid}${role.serverName ? `（${role.serverName}）` : ''}`; }
function destinationLabel(target: NteDestination, current: NteDestination): string {
  return target.isDirect ? '私聊' : !current.isDirect && target.channelId === current.channelId ? '本群' : `群聊（${target.guildId || target.channelId}）`;
}
function destinationFor(session: Session): NteDestination {
  if (!session.platform || !session.selfId || !session.userId) throw new Error('当前会话缺少账号身份。');
  const isDirect = session.isDirect;
  if (!isDirect && !session.channelId) throw new Error('当前会话缺少群聊身份。');
  return { ownerKey: `${session.platform}:${session.userId}`, platform: session.platform, selfId: session.selfId,
    userId: session.userId, channelId: isDirect ? `private:${session.userId}` : session.channelId!,
    guildId: isDirect ? '' : session.guildId ?? '', isDirect };
}
async function canManageGroup(session: Session): Promise<boolean> {
  const roles = session.event.member?.roles ?? [];
  if (roles.some(role => ['owner', 'admin', 'administrator'].includes(role.id))) return true;
  const user = await session.observeUser(['authority']);
  return user.authority >= 3;
}
function registerCommands(commands: FeatureCommands<NteCommand>): void {
  commands.add('异环', '异环功能菜单', () => ({ kind: 'menu' }))
    .add('异环绑定', '绑定异环账号', () => ({ kind: 'bind' }))
    .add('异环确认 [确认码]', '确认异环绑定', value => value && /^\d{6}$/.test(value) ? { kind: 'confirm', value } : { kind: 'invalid', message: '请发送“异环确认 <6位确认码>”。' })
    .add('异环账号', '查看当前账号与角色', () => ({ kind: 'account' }))
    .add('异环切换 <UID>', '切换游戏角色', value => value ? { kind: 'switch', value } : null)
    .add('异环解绑', '解除账号与自动任务', () => ({ kind: 'unbind' }))
    .add('异环状态', '双体力与每日状态', () => ({ kind: 'query', query: 'home', page: 1, variant: 'status' }))
    .add('异环卡片', '账号总览卡片', () => ({ kind: 'query', query: 'home', page: 1, variant: 'profile' }))
    .add('异环角色 [页码]', '查看角色列表', page => queryCommand('characters', page))
    .add('异环面板 <角色>', '查看角色面板', selector => selector ? { kind: 'query', query: 'characters', page: 1, selector } : null)
    .add('异环抽卡统计 [页码]', '卡池汇总与 S 级记录', page => queryCommand('gacha', page))
    .add('异环探索 [页码]', '探索进度', page => queryCommand('areas', page))
    .add('异环成就 [页码]', '成就进度', page => queryCommand('achievements', page))
    .add('异环房产 [页码]', '房产收藏', page => queryCommand('houses', page))
    .add('异环载具 [页码]', '载具收藏', page => queryCommand('vehicles', page))
    .add('异环签到', '社区与游戏签到', () => ({ kind: 'sign' }))
    .add('异环签到日历', '游戏签到奖励', () => queryCommand('sign-calendar'))
    .add('异环公告 [编号]', '官方公告列表或详情', id => id === undefined || /^\d+$/.test(id) ? { kind: 'news', id } : null)
    .add('异环兑换码 [范围]', '查询有来源的兑换码', range => range === undefined || range === '全部' ? { kind: 'codes', all: range === '全部' } : null)
    .add('异环配队 [角色]', '官方配队图', query => ({ kind: 'teams', args: query ? [query] : [] }))
    .add('异环日历', '活动日历', () => ({ kind: 'calendar' }))
    .add('异环养成 [角色] [当前等级] [目标等级]', '角色升级材料计算', (...args) => ({ kind: 'materials', args: args.filter((value): value is string => value !== undefined) }))
    .add('异环自动签到 <开关>', '设置每日自动签到', value => {
      const enabled = toggleArgument(value);
      return enabled === null ? { kind: 'invalid', message: '请发送“异环自动签到 开启”或“异环自动签到 关闭”。' } : { kind: 'subscription', subscription: 'auto_sign', enabled };
    })
    .add('异环体力提醒 <开关> [百分比]', '设置双体力提醒', (value, percent) => {
      const enabled = toggleArgument(value);
      if (enabled === null || (percent !== undefined && !/^\d+$/.test(percent))) return { kind: 'invalid', message: '用法：异环体力提醒 <开启/关闭> [1至100的整数百分比]。' };
      return { kind: 'subscription', subscription: 'stamina', enabled, threshold: percent === undefined ? 90 : Number(percent) };
    })
    .add('异环提醒 [位置]', '查看或切换个人提醒发送位置', value => {
      if (value === undefined) return { kind: 'reminder_destination' };
      if (value === '私聊' || value === '本群') return { kind: 'reminder_destination', target: value === '私聊' ? 'private' : 'group' };
      return { kind: 'invalid', message: '请发送“异环提醒 私聊”，或在目标群发送“异环提醒 本群”。' };
    })
    .add('异环订阅 <类型>', '订阅公告或兑换码', value => {
      const subscription = publicSubscription(value);
      return subscription ? { kind: 'subscription', subscription, enabled: true } : { kind: 'invalid', message: '可订阅“公告”或“兑换码”。' };
    })
    .add('异环取消订阅 <类型>', '取消公告或兑换码订阅', value => {
      const subscription = publicSubscription(value);
      return subscription ? { kind: 'subscription', subscription, enabled: false } : { kind: 'invalid', message: '可取消订阅“公告”或“兑换码”。' };
    })
    .add('异环订阅状态', '查看订阅与发送异常', () => ({ kind: 'subscription_status' }));
}
