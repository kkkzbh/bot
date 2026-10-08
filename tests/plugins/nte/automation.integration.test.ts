import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { Context } from 'koishi';
import { expect, it, vi } from 'vitest';
import { NteAutomation, type NteDestination, type NteAutomationAccounts } from '../../../src/plugins/nte/automation.js';
import type { NteAnnouncement, NteCode } from '../../../src/plugins/nte/contracts.js';
import { createTemporaryDirectory } from '../../support/temporary-directory.js';
import { ensureNteTables, NteStore } from '../../../src/plugins/nte/store.js';

const require = createRequire(import.meta.url);
const { Context: KoishiContext } = require('koishi') as { Context: new () => Context };
const { default: SQLite } = require('@koishijs/plugin-database-sqlite');
const privateChat: NteDestination = { ownerKey: 'onebot:42', platform: 'onebot', selfId: 'bot', userId: '42', channelId: 'private:42', guildId: '', isDirect: true };
const group = { ...privateChat, channelId: 'group1', guildId: 'group1', isDirect: false };
const START = Date.UTC(2026, 9, 7, 0);

async function fixture() {
  const directory = createTemporaryDirectory('nte-automation-');
  let ctx: Context;
  let automation: NteAutomation;
  let now = START;
  const role = { uid: '100001', nickname: '测试', serverId: null, serverName: null };
  let data: Record<string, unknown> = { staminaValue: 95, staminaMaxValue: 100, citystaminaValue: 10, citystaminaMaxValue: 100 };
  let posts: NteAnnouncement[] = [];
  let codes: NteCode[] = [];
  const delivery = vi.fn(async (_destination: NteDestination, _text: string) => {});
  const available = vi.fn(() => true);
  const accounts: NteAutomationAccounts = {
    getAccount: vi.fn(async ownerKey => ({ ownerKey, centerUid: '888', role, roles: [role] })),
    query: vi.fn(async () => ({ kind: 'home' as const, role: { ...role }, fetchedAt: now, data: { ...data } })),
    sign: vi.fn(async () => [{ kind: 'community' as const, status: 'ok' as const, message: '' }, { kind: 'game' as const, status: 'failed' as const, message: '游戏签到失败（HTTP 500）' }]),
  };
  const start = async () => {
    ctx = new KoishiContext();
    ctx.plugin(SQLite, { path: join(directory, 'jobs.db') });
    await ctx.start();
    automation = new NteAutomation(ctx, accounts, { announcements: async () => posts, codes: async () => codes }, {
      now: () => now, pollIntervalMs: 60_000, autoSignCron: '10 9 * * *', timezone: 'Asia/Shanghai', deliver: delivery, available,
    });
    await (ctx.model as unknown as { prepared(): Promise<void> }).prepared();
  };
  await start();
  return {
    get jobs() { return automation; }, get ctx() { return ctx; }, role, accounts, delivery, available,
    setData(value: Record<string, unknown>) { data = value; }, setPosts(value: NteAnnouncement[]) { posts = value; }, setCodes(value: NteCode[]) { codes = value; },
    advance(ms = 60_000) { now += ms; }, setNow(value: number) { now = value; },
    async restart() { await automation.stop(); await ctx.stop(); await start(); },
    async close() { await automation.stop(); await ctx.stop(); },
  };
}

it('signs on binding, persists daily signing and restores a disabled job at the chosen reminder destination', async () => {
  const f = await fixture();
  try {
    await expect(f.jobs.signAfterBinding(group)).resolves.toMatchObject([{ status: 'ok' }, { status: 'failed' }]);
    expect(f.accounts.sign).toHaveBeenCalledExactlyOnceWith(group.ownerKey);
    const [first] = await f.jobs.list(group);
    expect(first).toMatchObject({ kind: 'auto_sign', enabled: true, isDirect: true, userId: '42', nextAt: Date.UTC(2026, 9, 7, 1, 10), lastError: expect.stringContaining('HTTP 500') });
    expect(f.delivery).not.toHaveBeenCalled(); // Initial result belongs to the confirmation reply.
    await f.jobs.setReminderDestination(group);
    await f.jobs.set(privateChat, 'auto_sign', false);
    vi.mocked(f.accounts.sign).mockResolvedValue([{ kind: 'community', status: 'already_done', message: '' }, { kind: 'game', status: 'already_done', message: '' }]);
    await f.jobs.signAfterBinding(privateChat);
    expect(await f.jobs.list(group)).toMatchObject([{ id: first.id, enabled: true, isDirect: false, channelId: 'group1', lastError: '' }]);
    await f.restart();
    await f.jobs.tick();
    expect(f.accounts.sign).toHaveBeenCalledTimes(2);
    f.setNow(Date.UTC(2026, 9, 7, 1, 10));
    await f.jobs.tick();
    expect(f.accounts.sign).toHaveBeenCalledTimes(3);
    expect(f.delivery.mock.calls[0][0]).toMatchObject({ isDirect: false, channelId: 'group1' });
    await f.jobs.set(privateChat, 'auto_sign', false);
    f.setNow(Date.UTC(2026, 9, 8, 1, 10));
    await f.jobs.tick();
    expect(f.accounts.sign).toHaveBeenCalledTimes(3);
  } finally { await f.close(); }
});

it('persists unfinished binding sign work for the next poll and serializes it against polling', async () => {
  const f = await fixture();
  try {
    let release!: () => void;
    let started!: () => void;
    const entered = new Promise<void>(resolve => { started = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    vi.mocked(f.accounts.sign).mockImplementationOnce(async () => { started(); await gate; throw new Error('interrupted initial sign'); });
    const initial = f.jobs.signAfterBinding(group);
    const failed = expect(initial).rejects.toThrow('interrupted initial sign');
    await entered;
    expect((await f.jobs.list(group))[0]).toMatchObject({ enabled: true, nextAt: START });
    const poll = f.jobs.tick();
    expect(f.accounts.sign).toHaveBeenCalledTimes(1);
    release();
    await failed;
    await poll;
    expect(f.accounts.sign).toHaveBeenCalledTimes(2);
    expect(f.delivery).toHaveBeenCalledTimes(1);
    expect((await f.jobs.list(group))[0].nextAt).toBe(Date.UTC(2026, 9, 7, 1, 10));
  } finally { await f.close(); }
});

it('persists threshold episodes across restarts, unknown samples and uncertain deliveries', async () => {
  const f = await fixture();
  try {
    await f.jobs.set(privateChat, 'stamina', true);
    f.delivery.mockRejectedValueOnce(new Error('connection lost after send'));
    await f.jobs.tick();
    const [row] = await f.jobs.list(privateChat);
    expect(await f.jobs.failures([row.id])).toMatchObject([{ status: 'uncertain', error: 'connection lost after send' }]);
    await f.restart();
    f.advance(); await f.jobs.tick();
    f.setData({ staminaValue: null, staminaMaxValue: 100 });
    f.advance(); await f.jobs.tick();
    f.setData({ staminaValue: 99, staminaMaxValue: 100 });
    f.advance(); await f.jobs.tick();
    expect(f.delivery).toHaveBeenCalledTimes(1);
    f.setData({ staminaValue: 20, staminaMaxValue: 100 });
    f.advance(); await f.jobs.tick();
    f.setData({ staminaValue: 90, staminaMaxValue: 100 });
    f.advance(); await f.jobs.tick();
    expect(f.delivery).toHaveBeenCalledTimes(2);
    expect(f.delivery.mock.calls[1][1]).toContain('本性像素 90/100');
    f.role.uid = '100002';
    f.advance(); await f.jobs.tick();
    expect(f.delivery).toHaveBeenCalledTimes(3);
    await f.jobs.removeAccountTasks(privateChat.ownerKey);
    f.advance(); await f.jobs.tick();
    expect(f.delivery).toHaveBeenCalledTimes(3);
  } finally { await f.close(); }
});

it('seeds news cursors, shares a group subscription and proceeds after an uncertain earlier message', async () => {
  const f = await fixture();
  const post = (id: string): NteAnnouncement => ({ id, title: `公告${id}`, text: '', images: [], url: `https://www.tajiduo.com/${id}`, publishedAt: START + 1 });
  try {
    f.setPosts([post('1')]);
    await f.jobs.set(group, 'news', true);
    await f.jobs.set({ ...group, ownerKey: 'onebot:43', userId: '43' }, 'news', true);
    expect(await f.ctx.database.get('nte_subscription', {})).toHaveLength(1);
    f.setPosts([post('1'), post('2'), post('3')]);
    f.delivery.mockRejectedValueOnce(new Error('unconfirmed'));
    await f.jobs.tick();
    await f.restart();
    f.advance(); await f.jobs.tick();
    expect(f.delivery.mock.calls.map(call => call[1])).toEqual([
      '异环公告\n公告2\nhttps://www.tajiduo.com/2', '异环公告\n公告3\nhttps://www.tajiduo.com/3',
    ]);
    f.advance(); await f.jobs.tick();
    expect(f.delivery).toHaveBeenCalledTimes(2);
  } finally { await f.close(); }
});

it('pushes only newly announced unexpired codes and keeps personal destinations isolated', async () => {
  const f = await fixture();
  const other = { ...privateChat, ownerKey: 'onebot:43', userId: '43', channelId: 'private:43' };
  const code = (value: string, status: NteCode['status'], expiresAt: number | null): NteCode => ({ code: value, status, expiresAt, rewards: '奖励', region: 'cn', sourceUrl: 'https://www.tajiduo.com/post', publishedAt: START });
  try {
    f.setCodes([code('OLD', 'announced', START + 1e7)]);
    await f.jobs.set(privateChat, 'codes', true);
    await f.jobs.set(other, 'codes', true);
    f.setCodes([code('OLD', 'announced', START + 1e7), code('LIVE', 'announced', START + 1e7), code('PAST', 'expired', START - 1), code('MAYBE', 'unverified', null)]);
    await f.jobs.tick();
    expect(f.delivery.mock.calls.map(call => call[0].userId)).toEqual(['42', '43']);
    expect(f.delivery.mock.calls.every(call => call[1].includes('LIVE'))).toBe(true);
    expect(await f.jobs.list(privateChat)).toHaveLength(1);
    expect(await f.jobs.list(other)).toHaveLength(1);
  } finally { await f.close(); }
});

it('schedules daily signing in Shanghai, records partial failures and does not repeat after restart', async () => {
  const f = await fixture();
  try {
    await f.jobs.set(privateChat, 'auto_sign', true);
    await f.jobs.tick();
    expect(f.accounts.sign).not.toHaveBeenCalled();
    f.setNow(Date.UTC(2026, 9, 7, 1, 10));
    await f.jobs.tick();
    expect(f.accounts.sign).toHaveBeenCalledExactlyOnceWith('onebot:42');
    expect((await f.jobs.list(privateChat))[0]).toMatchObject({ nextAt: Date.UTC(2026, 9, 8, 1, 10), lastError: expect.stringContaining('HTTP 500') });
    expect(f.delivery.mock.calls[0][1]).toContain('社区：签到成功');
    await f.restart(); await f.jobs.tick();
    expect(f.accounts.sign).toHaveBeenCalledTimes(1);
  } finally { await f.close(); }
});

it('pauses unavailable destinations and drains an in-flight send during shutdown', async () => {
  const f = await fixture();
  try {
    await f.jobs.set(privateChat, 'stamina', true);
    f.available.mockReturnValue(false);
    await f.jobs.tick();
    expect(f.accounts.query).not.toHaveBeenCalled();
    expect((await f.jobs.list(privateChat))[0].lastError).toContain('不可用');
    let release!: () => void;
    let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    f.available.mockReturnValue(true);
    f.delivery.mockImplementation(async () => { entered(); await new Promise<void>(resolve => { release = resolve; }); });
    f.advance(); const tick = f.jobs.tick(); await started;
    let stopped = false;
    const stopping = f.jobs.stop().then(() => { stopped = true; });
    await Promise.resolve(); expect(stopped).toBe(false);
    release(); await tick; await stopping;
    await expect(f.jobs.tick()).rejects.toThrow('正在停止');
  } finally { await f.close(); }
});

it('keeps subscription writes outside a concurrently failing account transaction', async () => {
  const f = await fixture();
  try {
    ensureNteTables(f.ctx);
    await (f.ctx.model as unknown as { prepared(): Promise<void> }).prepared();
    const store = new NteStore(f.ctx.database);
    await expect(store.exclusive(async () => { throw new Error('before first statement'); })).rejects.toThrow('before first statement');
    let release!: () => void;
    let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const accountWrite = store.exclusive(async tx => {
      await tx.recordSignAttempt({ ownerKey: 'onebot:42', centerUid: '888', roleId: '100001', kind: 'game', signDate: '2026-10-07', status: 'ok', phase: null, httpStatus: null, providerCode: null, createdAt: START });
      entered(); await new Promise<void>(resolve => { release = resolve; });
      throw new Error('account transaction rejected');
    });
    const rejected = expect(accountWrite).rejects.toThrow('account transaction rejected');
    await started;
    const subscription = f.jobs.set(privateChat, 'stamina', true);
    await Promise.resolve();
    release(); await rejected; await subscription;
    expect(await f.jobs.list(privateChat)).toMatchObject([{ enabled: true, kind: 'stamina' }]);
    expect(await f.ctx.database.get('nte_sign_attempt', {})).toEqual([]);
  } finally { await f.close(); }
});

it('defaults group-created personal jobs to private and moves both jobs without resetting schedules or receipts', async () => {
  const f = await fixture();
  const other = { ...group, ownerKey: 'onebot:43', userId: '43' };
  try {
    await f.jobs.set(group, 'stamina', true);
    await f.jobs.set(group, 'auto_sign', true);
    await f.jobs.set(group, 'news', true);
    await f.jobs.set(other, 'stamina', true);
    await f.jobs.tick();
    expect(f.delivery.mock.calls.map(([target]) => [target.userId, target.isDirect, target.channelId]))
      .toEqual([['42', true, 'private:42'], ['43', true, 'private:43']]);
    const before = (await f.jobs.list(privateChat)).map(({ id, key, kind, state, nextAt, enabledAt }) => ({ id, key, kind, state, nextAt, enabledAt }));
    await f.jobs.setReminderDestination(group);
    await f.restart();
    expect(await f.jobs.reminderDestination(privateChat)).toEqual(group);
    expect((await f.jobs.list(privateChat)).map(({ id, key, kind, state, nextAt, enabledAt }) => ({ id, key, kind, state, nextAt, enabledAt }))).toEqual(before);
    expect(await f.jobs.list(privateChat)).toMatchObject([
      { kind: 'stamina', isDirect: false, channelId: 'group1' }, { kind: 'auto_sign', isDirect: false, channelId: 'group1' },
    ]);
    expect(await f.jobs.list(other)).toHaveLength(2); // Own job and shared group news only.
    expect((await f.jobs.list(other)).find(row => row.kind === 'stamina')).toMatchObject({ ownerKey: 'onebot:43', isDirect: true });
    f.advance(); await f.jobs.tick();
    expect(f.delivery).toHaveBeenCalledTimes(2); // Moving never replays a high episode.
    f.setNow(Date.UTC(2026, 9, 7, 1, 10)); await f.jobs.tick();
    expect(f.delivery.mock.calls.at(-1)?.[0]).toMatchObject({ kind: 'auto_sign', isDirect: false, channelId: 'group1', userId: '42' });
    await f.jobs.setReminderDestination(privateChat);
    await f.jobs.set(group, 'auto_sign', true); // Re-enabling from the group retains its stable job.
    await f.jobs.tick();
    expect(f.accounts.sign).toHaveBeenCalledTimes(1);
    expect(await f.jobs.list(privateChat)).toHaveLength(2);
    expect((await f.jobs.list(privateChat)).every(row => row.isDirect)).toBe(true);
    expect((await f.ctx.database.get('nte_subscription', { kind: 'news' }))[0]).toMatchObject({ channelId: 'group1', isDirect: false });
  } finally { await f.close(); }
});

it('remembers a chosen group before jobs exist and allows disabling from any conversation', async () => {
  const f = await fixture();
  const group2 = { ...group, channelId: 'group2', guildId: 'group2' };
  try {
    await f.jobs.setReminderDestination(group);
    expect(await f.ctx.database.get('nte_subscription', {})).toHaveLength(0);
    await f.restart();
    await f.jobs.set(privateChat, 'stamina', true);
    expect((await f.jobs.list(group2))[0]).toMatchObject({ isDirect: false, channelId: 'group1' });
    await f.jobs.set(group2, 'stamina', false);
    expect((await f.jobs.list(privateChat))[0].enabled).toBe(false);
    await f.jobs.setReminderDestination(group2);
    await f.jobs.set(privateChat, 'stamina', true);
    await f.jobs.tick();
    expect(f.delivery.mock.calls[0][0]).toMatchObject({ channelId: 'group2', isDirect: false });
    expect(await f.ctx.database.get('nte_subscription', {})).toHaveLength(1);
    await f.jobs.removeAccountTasks(privateChat.ownerKey);
    expect(await f.jobs.reminderDestination(group2)).toEqual(privateChat);
    await f.jobs.set(group2, 'stamina', true);
    expect((await f.jobs.list(privateChat))[0]).toMatchObject({ isDirect: true, channelId: 'private:42' });
  } finally { await f.close(); }
});

it('serializes destination changes behind in-flight deliveries', async () => {
  const f = await fixture();
  try {
    await f.jobs.set(privateChat, 'stamina', true);
    let release!: () => void;
    let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    f.delivery.mockImplementationOnce(async () => { entered(); await new Promise<void>(resolve => { release = resolve; }); });
    const tick = f.jobs.tick(); await started;
    let changed = false;
    const change = f.jobs.setReminderDestination(group).then(() => { changed = true; });
    await Promise.resolve(); expect(changed).toBe(false);
    release(); await tick; await change;
    expect(f.delivery.mock.calls[0][0].isDirect).toBe(true);
    f.setData({ staminaValue: 20, staminaMaxValue: 100 }); f.advance(); await f.jobs.tick();
    f.setData({ staminaValue: 95, staminaMaxValue: 100 }); f.advance(); await f.jobs.tick();
    expect(f.delivery.mock.calls[1][0]).toMatchObject({ isDirect: false, channelId: 'group1' });
  } finally { await f.close(); }
});
