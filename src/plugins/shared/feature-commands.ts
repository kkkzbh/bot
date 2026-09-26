import { Argv, Command, type Context, type Session } from 'koishi';

type CommandArgument = string | undefined;
type CommandBuilder<T> = (...args: CommandArgument[]) => T | null;

const DECLARATION_PATTERN = /<[^>]+>|\[[^\]]+\]/g;

/**
 * Feature commands run on Koishi's native command system. The root prefix decides
 * how a command is addressed, and the plugin filter decides where it is available.
 * A message whose arguments do not fit the grammar does not resolve to the command,
 * so it continues to chat, where the capability reference lets the assistant correct it.
 */
export class FeatureCommands<T> {
  private readonly names = new Set<string>();

  constructor(
    private readonly ctx: Context,
    private readonly handle: (session: Session, command: T) => Promise<unknown>,
  ) {}

  add(declaration: string, description: string, build: CommandBuilder<T>, aliases: string[] = []): this {
    const declared = declaration.match(DECLARATION_PATTERN)?.length ?? 0;
    const resolve = (args: CommandArgument[]) =>
      args.length <= declared ? build(...args.map(value => value?.trim() || undefined)) : null;
    const command = this.ctx.command(declaration, description, { captureQuote: false, strictOptions: true });
    for (const alias of aliases) command.alias(alias);
    const names = [command.name, ...aliases].map(name => Command.normalize(name));
    // Koishi evaluates alias filters while resolving the addressed command.
    const accepts = (session: Session) => {
      const argv = Argv.parse(commandText(session));
      const head = argv.tokens?.shift()?.content;
      if (!head || !names.includes(Command.normalize(head))) return true;
      return resolve(command.parse(argv).args ?? []) !== null;
    };
    for (const name of names) {
      command._aliases[name]!.filter = accepts;
      this.names.add(name);
    }
    command.action(async ({ session }, ...args: CommandArgument[]) => {
      const parsed = session ? resolve(args) : null;
      if (session && parsed !== null) await this.handle(session, parsed);
    });
    return this;
  }

  /** Whether the message names one of these commands, including malformed uses. */
  mentions(text: string): boolean {
    const head = text.trim().split(/\s/u, 1)[0] ?? '';
    return this.names.has(Command.normalize(head));
  }

  /** Whether this plugin's filter admits the session. */
  availableIn(session: Session): boolean {
    return this.ctx.filter(session);
  }
}

/** The message as the user addressed it, without the leading mention. */
export function commandText(session: Session): string {
  const carrier = session as Session & { stripped?: { content?: unknown }; content?: unknown };
  return String(carrier.stripped?.content ?? carrier.content ?? '').trim();
}
