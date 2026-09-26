import type { Context, Session } from 'koishi';
import { commandText, FeatureCommands } from '../shared/feature-commands.js';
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

  new FeatureCommands<'menu'>(ctx, async (session) => {
    const reply = await menuService.queryMenu(requireQqUserId(session));
    await services.nativeFeatureChat.sendReply(session, {
      featureId: 'feature-menu',
      commandId: 'menu',
      userText: commandText(session),
      reply,
      summary: '机器人返回了顶级功能菜单图片。',
      success: true,
      includeReplyPayload: true,
    });
  }).add('功能', '小祥功能菜单', () => 'menu');
}

function requireQqUserId(session: Session): string {
  const qqUserId = String(session.userId ?? '').trim();
  if (!qqUserId) throw new Error('feature menu requires session.userId.');
  return qqUserId;
}
