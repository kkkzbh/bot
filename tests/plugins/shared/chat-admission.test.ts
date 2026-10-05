import { createRequire } from 'node:module';
import { expect, it, vi } from 'vitest';
import '../../../src/plugins/shared/chatluna-init.js';
import { registerChatAdmission } from '../../../src/plugins/shared/chat-admission.js';
const require = createRequire(process.cwd() + '/package.json');
const { ChainMiddlewareRunStatus } = require('koishi-plugin-chatluna/chains');

it('admits product triggers through native invocation after checking sender permissions', async () => {
  let callback: any;
  const chain = { middleware: vi.fn((_name, handler) => { callback = handler; return { before: vi.fn() }; }) };
  const listeners = new Map<string, () => void>();
  const ctx = { get: () => ({ chatChain: chain, currentConfig: { blackList: 0 } }), bots: {}, serial: vi.fn(), on: (event: string, handler: () => void) => listeners.set(event, handler) };
  registerChatAdmission(ctx as never, 'natural-chat', async () => true);
  listeners.get('ready')!();
  listeners.get('chatluna/chat-chain-added')!();
  expect(chain.middleware).toHaveBeenCalledTimes(1);
  const session = { uid: 'onebot:user', resolve: async (value: unknown) => value };
  const context: any = {};
  expect(await callback(session, context)).toBe(ChainMiddlewareRunStatus.CONTINUE);
  expect(context.options.invocation).toMatchObject({ delivery: 'capture', source: { kind: 'natural-chat' } });
  ctx.serial.mockResolvedValueOnce(true);
  const blocked: any = {};
  expect(await callback(session, blocked)).toBe(ChainMiddlewareRunStatus.STOP);
  expect(blocked.options).toBeUndefined();
});
