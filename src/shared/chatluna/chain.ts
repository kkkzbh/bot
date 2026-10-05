import './init.js';
import type { Context } from 'koishi';

/** Results a ChatLuna chat chain middleware returns. */
export const { ChainMiddlewareRunStatus } = require('koishi-plugin-chatluna/chains') as {
  ChainMiddlewareRunStatus: { STOP: number; CONTINUE: number };
};

/**
 * Installs chat chain hooks once ChatLuna exposes its chain: when ChatLuna adds the chain, or
 * whenever the caller invokes the returned function (typically from its own ready handler).
 * `install` returns false while the chain is not available yet.
 */
export function onChatChain(ctx: Context, install: () => boolean): () => boolean {
  let installed = false;
  const ensure = () => (installed ||= install());
  ctx.on('chatluna/chat-chain-added', () => {
    ensure();
  });
  return ensure;
}
