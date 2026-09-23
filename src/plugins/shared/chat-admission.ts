import { randomUUID } from 'node:crypto';
import type { Context, Session } from 'koishi';
import type { ChatLunaService } from 'koishi-plugin-chatluna/services/chat';


/** Product triggers enter through the native invocation contract. */
export function registerChatAdmission(ctx: Context, name: string, admit: (session: Session) => boolean | Promise<boolean>) {
  let installed = false;
  const install = () => {
    if (installed) return;
    const { ChainMiddlewareRunStatus } = require('koishi-plugin-chatluna/chains');
    const service = ctx.get('chatluna') as ChatLunaService;
    const chain = service.chatChain;
    if (!chain) return;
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
    installed = true;
  };
  ctx.on('ready', install);
  ctx.on('chatluna/chat-chain-added', install);
}
