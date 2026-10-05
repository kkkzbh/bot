import '../../support/koishi-command-fixture.js';
import { App, Bot, h, type Context, type Session } from 'koishi';
import { afterEach, describe, expect, it } from 'vitest';
import { featureFilter } from '../../../scripts/deploy/migrations/migrate-feature-commands.mjs';
import { FeatureHelpRegistry } from '../../../src/plugins/native-feature-chat/help.js';
import { FeatureCommands } from '../../../src/plugins/shared/feature-commands.js';

class TestBot extends Bot {
  constructor(ctx: Context, readonly sent: Array<[string, string]>) {
    super(ctx, {}, 'test');
    this.selfId = 'bot';
  }

  async sendMessage(channelId: string, content: h.Fragment) {
    this.sent.push([channelId, h.normalize(content).join('')]);
    return [];
  }

  // A test bot has no adapter connection to close.
  override dispose() {
    return this.stop();
  }
}

let app: App | undefined;
afterEach(async () => {
  await app?.stop();
  app = undefined;
});

async function createApp() {
  app = new App({ prefix: [] });
  const sent: Array<[string, string]> = [];
  const chat: string[] = [];
  const classified: string[] = [];
  const registry = new FeatureHelpRegistry();
  // The loader resolves a plugin's $filter against each session in the same way.
  const feature = app.intersect(session => session.resolve(featureFilter(['100'])));
  app.provide('nativeFeatureChat', { registerCapability: registry.register.bind(registry), isCommandRequest: registry.isCommandRequest.bind(registry), sendReply: async (session: Session, reply: { reply: h.Fragment }) => { await session.send(reply.reply); } } as never);
  new FeatureCommands<string>(feature, { id: 'test', title: '测试', description: '测试命令', commandId: command => command, reference: () => '' }, async (_session, command) => `ran ${command}`)
    .add('课表', '本周课表', () => 'schedule')
    .add('成绩 [学期]', '学期成绩', (index) => index === undefined || /^\d+$/.test(index) ? `scores ${index ?? 'current'}` : null);
  app.middleware((session, next) => {
    if (registry.isCommandRequest(session)) classified.push(session.content ?? '');
    return next();
  }, true);
  app.middleware((session, next) => {
    chat.push(session.content ?? '');
    return next();
  });
  let bot!: TestBot;
  app.plugin((ctx: Context) => { bot = new TestBot(ctx, sent); });
  await app.start();

  const receive = async (content: string, guildId?: string) => {
    const session = bot.session({
      type: 'message',
      channel: { id: guildId ?? 'private:user', type: guildId ? 0 : 1 },
      guild: guildId ? { id: guildId } : undefined,
      user: { id: 'user' },
      message: { id: `${sent.length}:${chat.length}:${content}`, content, elements: h.parse(content) },
    }) as Session;
    await app!.parallel(session, 'message', session);
  };
  return { sent, chat, classified, receive };
}

describe('feature commands in the Koishi message pipeline', () => {
  it('runs commands addressed to the bot where the plugin filter admits them', async () => {
    const { sent, chat, classified, receive } = await createApp();
    await receive('<at id="bot"/> 课表', '100');
    await receive('成绩 2');
    expect(sent).toEqual([['100', 'ran schedule'], ['private:user', 'ran scores 2']]);
    expect(chat).toEqual([]);
    expect(classified).toHaveLength(sent.length);
  });

  it('leaves unaddressed group text to chat', async () => {
    const { sent, chat, classified, receive } = await createApp();
    await receive('课表', '100');
    expect(sent).toEqual([]);
    expect(chat).toEqual(['课表']);
    expect(classified).toEqual([]);
  });

  it('ignores commands in groups outside the plugin filter', async () => {
    const { sent, chat, classified, receive } = await createApp();
    await receive('<at id="bot"/> 课表', '200');
    expect(sent).toEqual([]);
    expect(chat).toEqual([]);
    expect(classified).toHaveLength(sent.length);
  });

  it.each([
    ['extra arguments', '<at id="bot"/> 课表 下周'],
    ['an argument outside the grammar', '<at id="bot"/> 成绩 -1'],
  ])('hands %s to chat', async (_label, content) => {
    const { sent, chat, classified, receive } = await createApp();
    await receive(content, '100');
    expect(sent).toEqual([]);
    expect(chat).toEqual([content]);
    expect(classified).toEqual([]);
  });
});
