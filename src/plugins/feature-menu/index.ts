import type { Context, Session } from 'koishi';
import { FeatureCommands } from '../../shared/feature-commands.js';
import type { NativeFeatureChatServiceLike } from '../../types/native-feature-chat.js';
import '../../types/native-feature-chat.js';
import {
  FeatureIndexMenuService,
  type FeatureIndexMenuPuppeteerLike,
} from './menu.js';

export const name = 'feature-menu';
export const inject = ['nativeFeatureChat', 'puppeteer'] as const;

export interface Config {}

interface FeatureMenuContext {
  nativeFeatureChat: NativeFeatureChatServiceLike;
  puppeteer: FeatureIndexMenuPuppeteerLike;
}

export function apply(ctx: Context, _config: Config = {}): void {
  const services = ctx as unknown as FeatureMenuContext;
  const menuService = new FeatureIndexMenuService(services.puppeteer);

  new FeatureCommands<'menu'>(ctx, {
    id: 'feature-menu', title: '功能菜单', description: '查看 bot 的用户功能入口。',
    commandId: command => command, reference: () => '发送“功能”查看功能菜单。',
  }, session => menuService.queryMenu(requireQqUserId(session))).add('功能', '小祥功能菜单', () => 'menu');
}

function requireQqUserId(session: Session): string {
  const qqUserId = String(session.userId ?? '').trim();
  if (!qqUserId) throw new Error('feature menu requires session.userId.');
  return qqUserId;
}
