import { Argv, Context } from 'koishi';
import { vi } from 'vitest';
import { FeatureCommands } from '../../src/plugins/shared/feature-commands.js';

// Plugins and commands must share Koishi's CommonJS runtime entry.
vi.mock('koishi', async () => (await import('node:module')).createRequire(import.meta.url)('koishi'));

interface CommandSessionLike {
  content?: string;
  stripped?: { content?: string; atSelf?: boolean };
  send?: (...args: any[]) => unknown;
  resolve?: (value: unknown) => unknown;
}

/** A real Koishi context whose services are replaced by the given test doubles. */
export function commandContext(services: Record<string, unknown>, filter?: (session: any) => boolean): Context {
  const root = new Context();
  const ctx = filter ? root.intersect(filter) : root;
  for (const [key, value] of Object.entries(services)) {
    Object.defineProperty(ctx, key, { value, configurable: true, writable: true });
  }
  return ctx;
}

/**
 * Delivers a message the way Koishi's command middleware does with no command
 * prefix configured: group messages resolve commands only when they mention the
 * bot, and the command's plugin filter decides whether it runs.
 */
export function commandHandler(ctx: Context) {
  return async (message: object, next: (...args: any[]) => unknown = vi.fn()): Promise<void> => {
    const session = message as CommandSessionLike;
    const content = String(session.stripped?.content ?? session.content ?? '').trim();
    const atSelf = session.stripped?.atSelf === true;
    session.stripped = { ...session.stripped, content, atSelf, appel: atSelf, hasAt: atSelf, prefix: null } as never;
    session.resolve ??= (value: unknown) => typeof value === 'function' ? value(session) : value;
    const argv = Argv.parse(content);
    argv.root = true;
    argv.session = session as never;
    if (!ctx.$commander.resolveCommand(argv)) {
      await next();
      return;
    }
    if (!argv.command!.ctx.filter(session as never)) return;
    const output = await argv.command!.execute(argv, next as never);
    if (output) await session.send?.(output);
  };
}

/** Resolves one private message against a feature's command grammar. */
export async function resolveFeatureCommand<T>(
  define: (commands: FeatureCommands<T>) => unknown,
  content: string,
): Promise<T | null> {
  const ctx = commandContext({ nativeFeatureChat: { registerCapability: () => () => {}, sendReply: async () => null } });
  let resolved: T | null = null;
  define(new FeatureCommands<T>(ctx, { id: 'parser-test', title: '测试', description: '解析器', commandId: () => 'test', reference: () => '' }, async (_session, command) => { resolved = command; return '已解析'; }));
  await commandHandler(ctx)({ isDirect: true, content });
  return resolved;
}
