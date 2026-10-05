import './fixtures.js';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  apply,
  createCommandHarness,
  createDatabase,
  createTempDir,
  extractAtIds,
  groupMessage,
  privateMessage,
  renderMessageContent,
} from './fixtures.js';
import { commandContext } from '../../support/koishi-command-fixture.js';

describe('hbu-jw plugin integration / admission', () => {
  it('passes group keywords that do not mention the bot through to chat', async () => {
    const { handler, database } = createCommandHarness();
    const session = groupMessage('教务绑定', '100', false);
    const next = vi.fn();
    await handler(session, next);

    expect(session.send).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
    expect(database.tables.get('hbu_jw_bind_challenge') ?? []).toHaveLength(0);
  });

  it('runs a mentioned command in an enabled group', async () => {
    const { handler, database } = createCommandHarness();
    const session = groupMessage('教务绑定');
    const next = vi.fn();
    await handler(session, next);

    expect(renderMessageContent(session.send.mock.calls[0]?.[0])).toContain('https://bot.example/jw/bind?token=');
    expect(next).not.toHaveBeenCalled();
    expect(database.tables.get('hbu_jw_bind_challenge')?.[0]).toMatchObject({
      ownerKey: 'onebot:1405359129',
      channelId: 'group:100',
      status: 'created',
    });
  });

  it.each(['教务', 'GPA', '完整课表', '成绩', '匿名成绩', '考试安排'])(
    'ignores %s in groups outside the plugin filter before querying or rendering', async (content) => {
      const { handler, queries, puppeteer } = createCommandHarness();
      const session = groupMessage(content, '200');
      const next = vi.fn();
      await handler(session, next);
      expect(session.send).not.toHaveBeenCalled();
      expect(next).not.toHaveBeenCalled();
      for (const query of queries) expect(query).not.toHaveBeenCalled();
      expect(puppeteer.page).not.toHaveBeenCalled();
    },
  );

  it.each(['成绩 -1', '教务确认 12345', '课表 下周'])('hands malformed %s to chat for correction', async (content) => {
    const { handler, queries } = createCommandHarness();
    const session = groupMessage(content);
    const next = vi.fn();
    await handler(session, next);
    expect(session.send).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
    for (const query of queries) expect(query).not.toHaveBeenCalled();
  });

  it('allows hbu-jw binding in private chats', async () => {
    const { handler, database } = createCommandHarness();
    const session = privateMessage('教务绑定');
    await handler(session, vi.fn());

    expect(renderMessageContent(session.send.mock.calls[0]?.[0])).toContain('https://bot.example/jw/bind?token=');
    expect(database.tables.get('hbu_jw_bind_challenge')?.[0]).toMatchObject({
      ownerKey: 'onebot:1405359129',
      channelId: 'private:1405359129',
      status: 'created',
    });
  });

  it('returns the menu in private chats', async () => {
    const { handler, getNavigatedHtml } = createCommandHarness();
    const session = privateMessage('教务');
    await handler(session, vi.fn());

    const reply = session.send.mock.calls[0]?.[0];
    expect(extractAtIds(reply)).toEqual(['1405359129']);
    expect(reply).toContainEqual(expect.objectContaining({
      type: 'img', attrs: expect.objectContaining({ src: expect.stringMatching(/^data:image\/png;base64,/) }),
    }));
    expect(getNavigatedHtml()).toContain('发送 <strong>教务</strong> 查看本菜单');
  });

  it.each([
    ['课表', true], ['选课结果', true], ['成绩', true],
    ['匿名成绩', true], ['考试安排', true], ['匿名成绩', false], ['gpa', false],
  ] as const)('asks unbound users to bind before %s, private=%s', async (content, isDirect) => {
    const { handler, queries } = createCommandHarness();
    const session = isDirect ? privateMessage(content) : groupMessage(content);
    await handler(session, vi.fn());
    expect(session.send).toHaveBeenCalledWith('请先发送“教务绑定”。');
    for (const query of queries) expect(query).not.toHaveBeenCalled();
  });

  it('rejects public http bind URLs and allows localhost http for development', () => {
    const dir = createTempDir();
    const createCtx = () => commandContext({
      baseDir: dir,
      database: createDatabase(),
      model: { extend: vi.fn() },
      server: { get: vi.fn(), post: vi.fn() },
      on: vi.fn(),
    });

    expect(() => apply(createCtx() as never, {
      bindPagePath: '/jw/bind',
      publicBaseUrl: 'http://example.com',
      credentialKekPath: join(dir, 'kek.key'),
    })).toThrow('必须是 https URL');

    expect(() => apply(createCtx() as never, {
      bindPagePath: '/jw/bind',
      publicBaseUrl: 'http://127.0.0.1:5140',
      credentialKekPath: join(dir, 'kek.key'),
    })).not.toThrow();
  });
});
