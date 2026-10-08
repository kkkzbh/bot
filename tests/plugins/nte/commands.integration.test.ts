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
  vi.spyOn(NteService.prototype, 'getAccount').mockResolvedValue({ ownerKey: 'onebot:42', centerUid: '888', role, roles: [role] });
  const sign = vi.spyOn(NteService.prototype, 'sign').mockResolvedValue([{ kind: 'game', status: 'ok', message: '' }]);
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
    for (const isDirect of [false, true]) {
      await send(message('异环绑定', isDirect));
      expect(binding).toHaveBeenLastCalledWith('onebot:42');
      expect(String(replies.at(-1)?.reply)).toContain('secret-token');
      expect(replies.at(-1)?.contextText).not.toContain('secret-token');
      await send(message('异环确认 123456', isDirect));
      expect(confirm).toHaveBeenLastCalledWith('onebot:42', '123456');
      expect(replies.at(-1)?.userText).toBe('异环确认 <确认码>');
      expect(replies.at(-1)?.contextText).not.toContain('123456');
      expect(replies.at(-1)?.contextText).not.toContain('null');
      expect(replies.at(-1)?.contextText).toContain('已开启每日自动签到');
      expect(replies.at(-1)?.contextText).toContain('后续结果发送到私聊');
      expect(replies.at(-1)?.contextText).toContain('签到成功');
      expect(sign).toHaveBeenLastCalledWith('onebot:42');
      expect(await ctx.database.get('nte_subscription', { kind: 'auto_sign' })).toMatchObject([{ enabled: true, isDirect: true, userId: '42' }]);
    }
    sign.mockClear();
    await send(message('异环订阅 公告', false));
    expect(replies.at(-1)?.success).toBe(false);
    expect(await ctx.database.get('nte_subscription', { kind: 'news' })).toHaveLength(0);
    await send(message('异环订阅 公告', false, ['admin']));
    expect(await ctx.database.get('nte_subscription', { kind: 'news' })).toMatchObject([{ kind: 'news', enabled: true, channelId: 'group1', isDirect: false }]);
    await send(message('异环取消订阅 公告', false));
    expect((await ctx.database.get('nte_subscription', { kind: 'news' }))[0].enabled).toBe(true);
    await send(message('异环取消订阅 公告', false, ['owner']));
    expect((await ctx.database.get('nte_subscription', { kind: 'news' }))[0].enabled).toBe(false);
    await send(message('异环体力提醒 开启 101', true));
    expect(replies.at(-1)?.contextText).toContain('1 到 100');
    await send(message('异环签到', false));
    expect(sign).toHaveBeenCalledExactlyOnceWith('onebot:42');
    expect(replies.at(-1)?.contextText).toContain('签到成功');
    await send(message('异环提醒 本群', true));
    expect(replies.at(-1)?.success).toBe(false);
    expect(await ctx.database.get('nte_reminder_destination', {})).toHaveLength(0);
    await send(message('异环自动签到 开启', false));
    expect(replies.at(-1)?.contextText).toContain('结果发送到私聊');
    await send(message('异环提醒 本群', false));
    expect(replies.at(-1)?.contextText).toContain('已设为本群');
    await send(message('异环体力提醒 开启', true));
    expect(replies.at(-1)?.contextText).toContain('群聊（group1）');
    const jobs = await ctx.database.get('nte_subscription', { $or: [{ kind: 'auto_sign' }, { kind: 'stamina' }] });
    expect(jobs).toHaveLength(2);
    expect(jobs.every(row => !row.isDirect && row.channelId === 'group1')).toBe(true);
    await send(message('异环订阅状态', true));
    expect(replies.at(-1)?.contextText).toContain('个人提醒位置：群聊（group1）');
    await send(message('异环提醒 私聊', false));
    expect(replies.at(-1)?.contextText).toContain('已设为私聊');
    await send(message('异环提醒', false));
    expect(replies.at(-1)?.contextText).toContain('个人提醒发送到私聊');
    await send(message('异环提醒 所有群', false));
    expect(replies.at(-1)?.success).toBe(false);

    await send(message('异环自动签到 关闭', true));
    confirm.mockRejectedValueOnce(new Error('确认码不正确'));
    sign.mockClear();
    await send(message('异环确认 000000', false));
    expect(sign).not.toHaveBeenCalled();
    expect((await ctx.database.get('nte_subscription', { kind: 'auto_sign' }))[0].enabled).toBe(false);
    expect(replies.at(-1)?.contextText).toContain('确认码不正确');

    sign.mockResolvedValueOnce([{ kind: 'game', status: 'failed', message: '游戏签到失败（HTTP 503）' }]);
    await send(message('异环确认 123456', true));
    expect(replies.at(-1)?.success).toBe(false);
    expect(replies.at(-1)?.contextText).toContain('异环绑定完成');
    expect(replies.at(-1)?.contextText).toContain('已开启每日自动签到');
    expect(replies.at(-1)?.contextText).toContain('HTTP 503');
    expect((await ctx.database.get('nte_subscription', { kind: 'auto_sign' }))[0]).toMatchObject({ enabled: true, lastError: expect.stringContaining('HTTP 503') });
  } finally { await ctx.stop(); }
});
