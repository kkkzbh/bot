import type { NativeFeatureCapability, NativeFeatureCommand, NativeFeatureReply } from '../../types/native-feature-chat.js';
import { Argv, Command, type Context, type Session } from 'koishi';
import { redactAdminLogContent } from './log-redaction.js';
import { featureFailure, resolveFeatureReply } from './feature-reply.js';
import { createBypassLineSplitOptions } from './outbound/index.js';

type CommandArgument = string | undefined;
type CommandBuilder<T> = (...args: CommandArgument[]) => T | null;

export interface FeatureDefinition<T> {
  id: string;
  title: string;
  description: string;
  commandId(command: T): string;
  reference(session: Session): string;
  availableIn?(session: Session): boolean;
  turnReference?: NativeFeatureCapability['turnReference'];
  requestText?(command: T, text: string): string;
  contextText?(command: T, text: string): string;
  preserveLines?: boolean;
}

type FeatureSender = (reply: NativeFeatureReply | string) => Promise<void>;
export type FeatureCommandResult = NativeFeatureReply | string
  | { kind: 'delivery'; run(send: FeatureSender): Promise<void> }
  | { kind: 'chat'; run(): Promise<unknown>; failure(error: unknown): NativeFeatureReply };

/** A service can commit/consume its work only after send resolves. */
export function commandDelivery(run: (send: FeatureSender) => Promise<void>): FeatureCommandResult {
  return { kind: 'delivery', run };
}

/** The native chat chain owns the response and history of AI command workflows. */
export function commandHandoff(run: () => Promise<unknown>, failure: (error: unknown) => NativeFeatureReply): FeatureCommandResult {
  return { kind: 'chat', run, failure };
}

const DECLARATION_PATTERN = /<[^>]+>|\[[^\]]+\]/g;

/**
 * Feature commands run on Koishi's native command system. The root prefix decides
 * how a command is addressed, and the plugin filter decides where it is available.
 * A message whose arguments do not fit the grammar does not resolve to the command,
 * so it continues to chat, where the capability reference lets the assistant correct it.
 */
export class FeatureCommands<T> {
  readonly definitions: NativeFeatureCommand[] = [];
  private readonly matchers: Array<(session: Session) => boolean> = [];

  constructor(
    private readonly ctx: Context,
    private readonly definition: FeatureDefinition<T>,
    private readonly handle: (session: Session, command: T) => Promise<FeatureCommandResult>,
  ) {
    const bridge = ctx.nativeFeatureChat;
    if (!bridge) throw new Error(`Feature ${definition.id} requires nativeFeatureChat.`);
    ctx.on('dispose', bridge.registerCapability({
      id: definition.id, title: definition.title, description: definition.description,
      commands: this.definitions,
      availableIn: session => this.availableIn(session),
      matchesCommand: session => this.isCommandRequest(session),
      buildReference: session => definition.reference(session),
      turnReference: definition.turnReference,
    }));
  }

  private async execute(session: Session, command: T): Promise<void> {
    let replyIndex = 0;
    const send: FeatureSender = async value => {
      const reply = resolveFeatureReply(value);
      const rawText = commandText(session);
      await this.ctx.nativeFeatureChat!.sendReply(session, {
        featureId: this.definition.id, commandId: this.definition.commandId(command), replyIndex: replyIndex++,
        userText: this.definition.requestText?.(command, rawText) ?? rawText,
        ...reply, contextText: this.definition.contextText?.(command, reply.contextText) ?? reply.contextText,
        success: reply.success ?? true,
        sendOptions: this.definition.preserveLines ? createBypassLineSplitOptions(session) : undefined,
      });
    };
    let result: FeatureCommandResult;
    try {
      result = await this.handle(session, command);
    } catch (error) {
      const detail = error instanceof Error ? error.stack ?? error.message : String(error);
      const sanitized = this.definition.contextText?.(command, detail) ?? detail;
      this.ctx.logger('feature-commands').warn('feature=%s command=%s stage=handler error=%s',
        this.definition.id, this.definition.commandId(command), redactAdminLogContent(sanitized));
      result = featureFailure(`${this.definition.title}操作失败，请稍后重试。`);
    }
    if (typeof result === 'object' && 'kind' in result) {
      if (result.kind === 'chat') {
        try { await result.run(); } catch (error) { await send(result.failure(error)); }
        return;
      }
      let delivered = false;
      await result.run(async reply => { await send(reply); delivered = true; });
      if (!delivered) throw new Error(`Feature ${this.definition.id} completed without a reply.`);
    } else {
      await send(result);
    }
  }

  add(declaration: string, description: string, build: CommandBuilder<T>, aliases: string[] = []): this {
    this.definitions.push({ declaration, description, aliases: [...aliases] });
    const declared = declaration.match(DECLARATION_PATTERN)?.length ?? 0;
    const resolve = (args: CommandArgument[]) =>
      args.length <= declared ? build(...args.map(value => value?.trim() || undefined)) : null;
    const command = this.ctx.command(declaration, description, { captureQuote: false, strictOptions: true });
    for (const alias of aliases) command.alias(alias);
    const names = [command.name, ...aliases].map(name => Command.normalize(name));
    // Koishi evaluates alias filters while resolving the addressed command.
    const matches = (session: Session): boolean | null => {
      const argv = Argv.parse(commandText(session));
      const head = argv.tokens?.shift()?.content;
      if (!head || !names.includes(Command.normalize(head))) return null;
      return resolve(command.parse(argv).args ?? []) !== null;
    };
    this.matchers.push(session => matches(session) === true);
    for (const name of names) command._aliases[name]!.filter = session => matches(session) !== false;
    command.action(async ({ session }, ...args: CommandArgument[]) => {
      const parsed = session ? resolve(args) : null;
      if (session && parsed !== null) await this.execute(session, parsed);
    });
    return this;
  }

  /** Use the same address, scope and grammar rules as command execution. */
  private isCommandRequest(session: Session): boolean {
    if (!session.isDirect && !session.stripped?.appel && !session.stripped?.atSelf) return false;
    return this.ctx.filter(session) && this.matchers.some(matches => matches(session));
  }

  /** Whether this plugin's filter admits the session. */
  availableIn(session: Session): boolean {
    return this.ctx.filter(session) && (this.definition.availableIn?.(session) ?? true);
  }
}

/** The message as the user addressed it, without the leading mention. */
export function commandText(session: Session): string {
  const carrier = session as Session & { stripped?: { content?: unknown }; content?: unknown };
  return String(carrier.stripped?.content ?? carrier.content ?? '').trim();
}

export function unhandledFeatureCommand(command: never): never {
  throw new Error(`Unhandled feature command: ${JSON.stringify(command)}`);
}
