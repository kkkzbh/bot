import './hbu-jw-fixture.js';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  HbuJwHttpClient
} from '../src/plugins/hbu-jw/jw-client.js';
import { apply, createDatabase, createPuppeteerHarness, createTempDir, extractAtIds, renderMessageContent } from './hbu-jw-fixture.js';


function createAdmissionHarness(allowedGroups: string, naturalTriggerGroups: string) {
  const dir = createTempDir();
  const middleware = vi.fn();
  const { puppeteer } = createPuppeteerHarness();
  const queries = [
    'getAllPassingScores', 'getThisTermScores', 'getThisSemesterSchedule',
    'getCourseSelectionResult', 'getExamSchedule',
  ] as const;
  const querySpies = queries.map((name) => vi.spyOn(HbuJwHttpClient.prototype, name));
  apply({
    baseDir: dir, database: createDatabase(), model: { extend: vi.fn() },
    server: { get: vi.fn(), post: vi.fn() }, middleware, on: vi.fn(), puppeteer,
  }, {
    bindPagePath: '/jw/bind', publicBaseUrl: 'https://bot.example',
    credentialKekPath: join(dir, 'kek.key'), allowedGroups,
    naturalTriggerEnabled: true, naturalTriggerGroups,
  });
  return { handler: middleware.mock.calls[0][0], queries: querySpies, puppeteer };
}

describe('hbu-jw plugin integration / admission', () => {
  it('passes bare hbu-jw keywords through outside natural trigger groups', async () => {
    const dir = createTempDir();
    const database = createDatabase();
    const middleware = vi.fn();
    const ctx = {
      baseDir: dir,
      database,
      model: { extend: vi.fn() },
      server: { get: vi.fn(), post: vi.fn() },
      middleware,
      on: vi.fn(),
    };

    apply(ctx as never, {
      bindPagePath: '/jw/bind',
      publicBaseUrl: 'https://bot.example',
      credentialKekPath: join(dir, 'kek.key'),
      allowedGroups: '100',
      naturalTriggerEnabled: true,
      naturalTriggerGroups: '200',
    });

    const handler = middleware.mock.calls[0]?.[0];
    const send = vi.fn();
    const next = vi.fn();
    await handler({
      platform: 'onebot',
      userId: '1405359129',
      channelId: 'group:100',
      guildId: '100',
      content: '教务绑定',
      send,
    }, next);

    expect(send).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
    expect(database.tables.get('hbu_jw_bind_challenge') ?? []).toHaveLength(0);
  });

  it('passes bare hbu-jw keywords through when natural trigger is disabled', async () => {
    const dir = createTempDir();
    const database = createDatabase();
    const middleware = vi.fn();
    const ctx = {
      baseDir: dir,
      database,
      model: { extend: vi.fn() },
      server: { get: vi.fn(), post: vi.fn() },
      middleware,
      on: vi.fn(),
    };

    apply(ctx as never, {
      bindPagePath: '/jw/bind',
      publicBaseUrl: 'https://bot.example',
      credentialKekPath: join(dir, 'kek.key'),
      allowedGroups: '100',
      naturalTriggerGroups: '100',
    });

    const handler = middleware.mock.calls[0]?.[0];
    const send = vi.fn();
    const next = vi.fn();
    await handler({
      platform: 'onebot',
      userId: '1405359129',
      channelId: 'group:100',
      guildId: '100',
      content: '教务绑定',
      send,
    }, next);

    expect(send).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
    expect(database.tables.get('hbu_jw_bind_challenge') ?? []).toHaveLength(0);
  });

  it('accepts explicitly mentioned hbu-jw keywords outside natural trigger groups', async () => {
    const dir = createTempDir();
    const database = createDatabase();
    const middleware = vi.fn();
    const ctx = {
      baseDir: dir,
      database,
      model: { extend: vi.fn() },
      server: { get: vi.fn(), post: vi.fn() },
      middleware,
      on: vi.fn(),
    };

    apply(ctx as never, {
      bindPagePath: '/jw/bind',
      publicBaseUrl: 'https://bot.example',
      credentialKekPath: join(dir, 'kek.key'),
      allowedGroups: '100',
      naturalTriggerEnabled: true,
      naturalTriggerGroups: '200',
    });

    const handler = middleware.mock.calls[0]?.[0];
    const send = vi.fn();
    const next = vi.fn();
    await handler({
      platform: 'onebot',
      userId: '1405359129',
      channelId: 'group:100',
      guildId: '100',
      content: '<at id="100000001"/> 教务绑定',
      stripped: { content: '教务绑定', atSelf: true },
      send,
    }, next);

    const reply = send.mock.calls[0]?.[0];
    expect(renderMessageContent(reply)).toContain('https://bot.example/jw/bind?token=');
    expect(next).not.toHaveBeenCalled();
    expect(database.tables.get('hbu_jw_bind_challenge')?.[0]).toMatchObject({
      ownerKey: 'onebot:1405359129',
      channelId: 'group:100',
      status: 'created',
    });
  });

  it.each(['教务', 'GPA', '完整课表', '成绩', '匿名成绩', '考试安排'])(
    'denies %s outside allowed groups before querying or rendering', async (content) => {
      const { handler, queries, puppeteer } = createAdmissionHarness('100', '200');
      const send = vi.fn();
      await handler({
        platform: 'onebot', userId: '1405359129',
        channelId: 'group:200', guildId: '200', content, send,
      }, vi.fn());
      expect(send).toHaveBeenCalledWith('当前群未开启教务系统功能。');
      for (const query of queries) expect(query).not.toHaveBeenCalled();
      expect(puppeteer.page).not.toHaveBeenCalled();
    },
  );

  it('allows hbu-jw binding in private chats regardless of the group allowlist', async () => {
    const dir = createTempDir();
    const database = createDatabase();
    const middleware = vi.fn();
    const ctx = {
      baseDir: dir,
      database,
      model: { extend: vi.fn() },
      server: { get: vi.fn(), post: vi.fn() },
      middleware,
      on: vi.fn(),
    };

    apply(ctx as never, {
      bindPagePath: '/jw/bind',
      publicBaseUrl: 'https://bot.example',
      credentialKekPath: join(dir, 'kek.key'),
      allowedGroups: '',
    });

    const handler = middleware.mock.calls[0]?.[0];
    const send = vi.fn();
    await handler({
      platform: 'onebot',
      userId: '1405359129',
      channelId: 'private:1405359129',
      isDirect: true,
      content: '教务绑定',
      send,
    }, vi.fn());

    expect(renderMessageContent(send.mock.calls[0]?.[0])).toContain('https://bot.example/jw/bind?token=');
    expect(database.tables.get('hbu_jw_bind_challenge')?.[0]).toMatchObject({
      ownerKey: 'onebot:1405359129',
      channelId: 'private:1405359129',
      status: 'created',
    });
  });

  it('allows the menu keyword in private chats regardless of the group allowlist', async () => {
    const dir = createTempDir();
    const database = createDatabase();
    const middleware = vi.fn();
    const { puppeteer, getNavigatedHtml } = createPuppeteerHarness();
    const ctx = {
      baseDir: dir,
      database,
      model: { extend: vi.fn() },
      server: { get: vi.fn(), post: vi.fn() },
      middleware,
      on: vi.fn(),
      puppeteer,
    };

    apply(ctx as never, {
      bindPagePath: '/jw/bind',
      publicBaseUrl: 'https://bot.example',
      credentialKekPath: join(dir, 'kek.key'),
      allowedGroups: '',
    });

    const handler = middleware.mock.calls[0]?.[0];
    const send = vi.fn();
    await handler({
      platform: 'onebot',
      userId: '1405359129',
      channelId: 'private:1405359129',
      isDirect: true,
      content: '教务',
      send,
    }, vi.fn());

    const reply = send.mock.calls[0]?.[0];
    expect(extractAtIds(reply)).toEqual(['1405359129']);
    expect(reply).toContainEqual(expect.objectContaining({
      type: 'img', attrs: expect.objectContaining({ src: expect.stringMatching(/^data:image\/png;base64,/) }),
    }));
    expect(getNavigatedHtml()).toContain('发送 <strong>教务</strong> 查看本菜单');
  });

  it.each([
    ['课表', true], ['选课结果', true], ['成绩', true],
    ['匿名成绩', true], ['考试安排', true], ['匿名成绩', false],
  ] as const)('asks unbound users to bind before %s, private=%s', async (content, isDirect) => {
    const { handler, queries } = createAdmissionHarness(isDirect ? '' : '100', '100');
    const send = vi.fn();
    await handler({
      platform: 'onebot', userId: '1405359129', isDirect,
      channelId: isDirect ? 'private:1405359129' : 'group:100',
      guildId: isDirect ? undefined : '100', content, send,
    }, vi.fn());
    expect(send).toHaveBeenCalledWith('请先发送“教务绑定”。');
    for (const query of queries) expect(query).not.toHaveBeenCalled();
  });

  it('rejects public http bind URLs and allows localhost http for development', () => {
    const dir = createTempDir();
    const createCtx = () => ({
      baseDir: dir,
      database: createDatabase(),
      model: { extend: vi.fn() },
      server: { get: vi.fn(), post: vi.fn() },
      middleware: vi.fn(),
      on: vi.fn(),
    });

    expect(() => apply(createCtx() as never, {
      bindPagePath: '/jw/bind',
      publicBaseUrl: 'http://example.com',
      credentialKekPath: join(dir, 'kek.key'),
      allowedGroups: '',
    })).toThrow('必须是 https URL');

    expect(() => apply(createCtx() as never, {
      bindPagePath: '/jw/bind',
      publicBaseUrl: 'http://127.0.0.1:5140',
      credentialKekPath: join(dir, 'kek.key'),
      allowedGroups: '',
    })).not.toThrow();
  });

  it('requires the hbu-jw allowlist to be explicitly configured', () => {
    const dir = createTempDir();
    const ctx = {
      baseDir: dir,
      database: createDatabase(),
      model: { extend: vi.fn() },
      server: { get: vi.fn(), post: vi.fn() },
      middleware: vi.fn(),
      on: vi.fn(),
    };

    expect(() => apply(ctx as never, {
      bindPagePath: '/jw/bind',
      publicBaseUrl: 'https://bot.example',
      credentialKekPath: join(dir, 'kek.key'),
    })).toThrow('hbu-jw.allowedGroups 必须显式配置');
  });
});
