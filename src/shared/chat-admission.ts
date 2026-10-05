import { randomUUID } from 'node:crypto';
import type { Context, Session } from 'koishi';
import type { ChatLunaService } from './chatluna/types.js';
import { ChainMiddlewareRunStatus, onChatChain } from './chatluna/chain.js';

/** Product triggers enter through the native invocation contract. */
export function registerChatAdmission(ctx: Context, name: string, admit: (session: Session) => boolean | Promise<boolean>) {
  const install = onChatChain(ctx, () => {
    const service = ctx.get('chatluna') as ChatLunaService;
    const chain = service.chatChain;
    if (!chain) return false;
    chain.middleware(name as never, async (session, context) => {
      if (!await admit(session)) return ChainMiddlewareRunStatus.CONTINUE;
      if (ctx.bots[session.uid] || await session.resolve(service.currentConfig.blackList) === 1 ||
          await ctx.serial('chatluna/before-check-sender', session)) return ChainMiddlewareRunStatus.STOP;
      context.options ??= {};
      context.options.invocation = {
        requestId: randomUUID(), delivery: 'capture', source: { kind: name }, variables: {},
      };
      return ChainMiddlewareRunStatus.CONTINUE;
    }, ctx).before('allow_reply' as never);
    return true;
  });
  ctx.on('ready', () => {
    install();
  });
}
