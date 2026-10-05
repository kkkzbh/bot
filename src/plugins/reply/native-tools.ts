import type {} from 'koishi-plugin-chatluna-agent';
import type { Context, Session } from 'koishi';
import type { ChatLunaService } from 'koishi-plugin-chatluna/services/chat';
import type { ResolveAllowedToolsOptions, ToolRouteProfile } from '../../types/tool-policy.js';
import { createAllowToolMask } from '../../shared/tool-mask.js';

export async function resolveNativeToolMask(ctx: Context, session: Session, route: ToolRouteProfile, room: ResolveAllowedToolsOptions['room']) {
  const service = ctx.get('chatluna') as ChatLunaService;
  const product = await ctx.toolPolicy!.resolveToolMask(session, route, room);
  const permission = ctx.chatluna_agent.permission;
  const agent = permission.createMainToolMask(session);
  const calls = await permission.createToolCallMask(session, agent);
  const permitted = new Set(service.platform.getFilteredTools(product));
  const callable = new Set(service.platform.getFilteredTools(calls));
  return createAllowToolMask(service.platform.getFilteredTools(agent)
    .filter(name => permitted.has(name) && callable.has(name)));
}
