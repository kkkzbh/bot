import '../../support/koishi-command-fixture.js';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { Context } from 'koishi';
import { afterEach, expect, it, vi } from 'vitest';
import { commandHandler } from '../../support/koishi-command-fixture.js';
import { createTemporaryDirectory } from '../../support/temporary-directory.js';
import { apply, Config } from '../../../src/plugins/nte/index.js';
import { NteService } from '../../../src/plugins/nte/service.js';
import { NteContentService } from '../../../src/plugins/nte/content.js';
import type { NativeFeatureReply } from '../../../src/types/native-feature-chat.js';

const require = createRequire(import.meta.url);
const { Context: KoishiContext } = require('koishi') as { Context: new () => Context };
const { default: SQLite } = require('@koishijs/plugin-database-sqlite');
const { default: Server } = require('@koishijs/plugin-server');
afterEach(() => vi.restoreAllMocks());

it('keeps binding secrets out of history and requires group administration for shared subscriptions', async () => {
  const directory = createTemporaryDirectory('nte-commands-');
  const ctx = new KoishiContext();
  ctx.baseDir = directory;
  ctx.plugin(SQLite, { path: join(directory, 'nte.db') });
  ctx.plugin(Server, { host: '127.0.0.1', port: 0 });
  const replies: Array<NativeFeatureReply & { userText: string }> = [];
  Object.defineProperty(ctx, 'nativeFeatureChat', { value: {
    registerCapability: () => () => {},
    sendReply: async (_session: unknown, reply: NativeFeatureReply & { userText: string }) => { replies.push(reply); },
  } });
  Object.defineProperty(ctx, 'puppeteer', { value: {} });
  const binding = vi.spyOn(NteService.prototype, 'startBinding').mockResolvedValue({ url: 'https://bind.example/nte/bind?token=secret-token', expiresAt: Date.now() + 60_000 });
  const role = { uid: '100001', nickname: '玩家', serverId: null, serverName: null };
  const confirm = vi.spyOn(NteService.prototype, 'confirm').mockResolvedValue({ ownerKey: 'onebot:42', centerUid: '888', role, roles: [role] });
  vi.spyOn(NteContentService.prototype, 'announcements').mockResolvedValue([]);
  try {
    await ctx.start();
    await ctx.lifecycle.flush();
    apply(ctx, Config({} as Config));
    await (ctx.model as unknown as { prepared(): Promise<void> }).prepared();
    const send = commandHandler(ctx);
    const message = (content: string, isDirect: boolean, roles: string[] = []) => ({
      content, platform: 'onebot', selfId: 'bot', userId: '42', channelId: isDirect ? 'private:42' : 'group1',
      guildId: isDirect ? undefined : 'group1', isDirect, stripped: { content, atSelf: !isDirect },
      event: { member: { roles: roles.map(id => ({ id })) } }, observeUser: async () => ({ authority: 1 }),
    });
    await send(message('异环绑定', false));
    expect(binding).not.toHaveBeenCalled();
    expect(replies.at(-1)?.contextText).toContain('私聊');
    await send(message('异环绑定', true));
    expect(binding).toHaveBeenCalledExactlyOnceWith('onebot:42');
    expect(String(replies.at(-1)?.reply)).toContain('secret-token');
    expect(replies.at(-1)?.contextText).not.toContain('secret-token');
    await send(message('异环确认 123456', true));
    expect(confirm).toHaveBeenCalledExactlyOnceWith('onebot:42', '123456');
    expect(replies.at(-1)?.userText).toBe('异环确认 <确认码>');
    expect(replies.at(-1)?.contextText).not.toContain('123456');
    expect(replies.at(-1)?.contextText).not.toContain('null');
    await send(message('异环订阅 公告', false));
    expect(replies.at(-1)?.success).toBe(false);
    expect(await ctx.database.get('nte_subscription', {})).toHaveLength(0);
    await send(message('异环订阅 公告', false, ['admin']));
    expect(await ctx.database.get('nte_subscription', {})).toMatchObject([{ kind: 'news', enabled: true, channelId: 'group1', isDirect: false }]);
    await send(message('异环取消订阅 公告', false));
    expect((await ctx.database.get('nte_subscription', {}))[0].enabled).toBe(true);
    await send(message('异环取消订阅 公告', false, ['owner']));
    expect((await ctx.database.get('nte_subscription', {}))[0].enabled).toBe(false);
    await send(message('异环体力提醒 开启 101', true));
    expect(replies.at(-1)?.contextText).toContain('1 到 100');
  } finally { await ctx.stop(); }
});
