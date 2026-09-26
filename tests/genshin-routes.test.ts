import './genshin-fixture.js';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { credentialAad } from '../src/plugins/genshin/credential.js';
import {
  GenshinPreviewCodeClient
} from '../src/plugins/genshin/preview-codes.js';
import {
  GenshinDailyNoteVerificationRequiredError,
  GenshinTakumiClient
} from '../src/plugins/genshin/takumi-client.js';
import type {
  GenshinCredentialPayload
} from '../src/plugins/genshin/types.js';
import { renderGenshinBindPage } from '../src/plugins/genshin/web/bind-page.js';
import { renderGenshinStatusVerificationPage } from '../src/plugins/genshin/web/status-verification-page.js';
import {
  decryptEnvelopeJson,
  loadOrCreateKek
} from '../src/plugins/shared/credential-crypto.js';
import { apply, createDatabase, createPuppeteerHarness, createTempDir, dailyNote, extractAtIds, gachaItem, previewCodeInfo, renderMessageContent, role, seedCredential } from './genshin-fixture.js';

describe('genshin plugin routes and middleware', () => {
  it('registers tables, bind routes, and private bind middleware', async () => {
    const dir = createTempDir();
    const database = createDatabase();
    const middleware = vi.fn();
    const { puppeteer } = createPuppeteerHarness();
    const server = {
      use: vi.fn(),
      get: vi.fn(),
      post: vi.fn(),
    };
    const ctx = {
      baseDir: dir,
      database,
      model: { extend: vi.fn() },
      server,
      middleware,
      on: vi.fn(),
      puppeteer,
    };

    apply(ctx as never, {
      bindPagePath: '/genshin/bind',
      publicBaseUrl: 'https://genshin.example',
      credentialKekPath: join(dir, 'kek.key'),
      autoSignEnabled: false,
      allowedGroups: '',
    });

    expect(ctx.model.extend).toHaveBeenCalledWith('genshin_bind_challenge', expect.anything(), expect.anything());
    expect(ctx.model.extend).toHaveBeenCalledWith('genshin_status_verification', expect.anything(), expect.anything());
    expect(ctx.model.extend).toHaveBeenCalledWith('genshin_gacha_record', expect.anything(), expect.anything());
    expect(ctx.model.extend).toHaveBeenCalledWith('genshin_gacha_sync_state', expect.anything(), expect.anything());
    expect(server.use).toHaveBeenCalledWith(expect.any(Function));
    expect(server.get).toHaveBeenCalledWith('/genshin/bind', expect.any(Function));
    expect(server.get).toHaveBeenCalledWith('/genshin/bind/status', expect.any(Function));
    expect(server.get).toHaveBeenCalledWith('/genshin/bind/status-verification', expect.any(Function));
    expect(server.post).toHaveBeenCalledWith('/genshin/bind/submit', expect.any(Function));
    expect(server.post).toHaveBeenCalledWith('/genshin/bind/status-verification/submit', expect.any(Function));
    const guard = server.use.mock.calls[0]?.[0];
    const next = vi.fn(async () => undefined);
    const forbidden = { host: 'genshin.example', path: '/', status: 200, body: '' };
    await guard(forbidden, next);
    expect(forbidden).toMatchObject({ status: 404, body: 'Not Found' });
    expect(next).not.toHaveBeenCalled();
    await guard({ host: 'genshin.example', path: '/genshin/bind' }, next);
    await guard({ host: 'genshin.example', path: '/genshin/bind/status' }, next);
    await guard({ host: 'genshin.example', path: '/genshin/bind/status-verification' }, next);
    await guard({ host: 'genshin.example', path: '/genshin/bind/status-verification/submit' }, next);
    await guard({ host: 'other.example', path: '/' }, next);
    expect(next).toHaveBeenCalledTimes(5);
    const handler = middleware.mock.calls[0]?.[0];
    const send = vi.fn();
    await handler({
      platform: 'onebot',
      userId: '1405359129',
      channelId: 'private:1405359129',
      isDirect: true,
      content: '原神绑定',
      send,
    }, vi.fn());

    expect(renderMessageContent(send.mock.calls[0]?.[0])).toContain('https://genshin.example/genshin/bind?token=');
    expect(database.tables.get('genshin_bind_challenge')?.[0]).toMatchObject({
      ownerKey: 'onebot:1405359129',
      channelId: 'private:1405359129',
      status: 'created',
    });
  });

  it('returns the genshin menu in allowed natural-trigger groups without creating a binding challenge', async () => {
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
      publicBaseUrl: 'https://genshin.example',
      credentialKekPath: join(dir, 'kek.key'),
      autoSignEnabled: false,
      allowedGroups: '100',
      naturalTriggerEnabled: true,
      naturalTriggerGroups: '100',
    });

    const handler = middleware.mock.calls[0]?.[0];
    const send = vi.fn();
    await handler({
      platform: 'onebot',
      userId: '1405359129',
      channelId: 'group:100',
      guildId: '100',
      content: '原神',
      send,
    }, vi.fn());

    const reply = send.mock.calls[0]?.[0];
    expect(extractAtIds(reply)).toEqual(['1405359129']);
    expect(reply).toContainEqual(expect.objectContaining({
      type: 'img', attrs: expect.objectContaining({ src: expect.stringMatching(/^data:image\/png;base64,/) }),
    }));
    expect(getNavigatedHtml()).toContain('原神功能菜单');
    expect(database.tables.get('genshin_bind_challenge') ?? []).toHaveLength(0);
  });

  it('returns official preview information followed by three copyable code messages', async () => {
    const dir = createTempDir();
    const queryLatest = vi.spyOn(GenshinPreviewCodeClient.prototype, 'queryLatest').mockResolvedValue(previewCodeInfo());
    const middleware = vi.fn();
    const { puppeteer } = createPuppeteerHarness();
    const ctx = {
      baseDir: dir,
      database: createDatabase(),
      model: { extend: vi.fn() },
      server: { get: vi.fn(), post: vi.fn() },
      middleware,
      on: vi.fn(),
      puppeteer,
    };
    apply(ctx as never, {
      publicBaseUrl: 'https://genshin.example',
      credentialKekPath: join(dir, 'kek.key'),
      autoSignEnabled: false,
      allowedGroups: '100',
      naturalTriggerEnabled: false,
    });

    const send = vi.fn();
    const next = vi.fn();
    await middleware.mock.calls[0]?.[0]({
      platform: 'onebot',
      userId: '1405359129',
      channelId: 'group:100',
      guildId: '100',
      content: '原神兑换码',
      send,
    }, next);

    const reply = renderMessageContent(send.mock.calls[0]?.[0]);
    expect(reply).toContain('《原神》7.0版本「无神怜爱的雪国」前瞻特别节目');
    expect(reply).toContain('1. 无神怜爱的雪国');
    expect(reply).toContain('2. 欢迎来到至冬');
    expect(reply).toContain('3. 冰中雪影奥黛塔');
    expect(reply).toContain('来源：米游社官方前瞻直播');
    expect(send.mock.calls.map(([message]) => renderMessageContent(message))).toEqual([
      reply,
      '无神怜爱的雪国',
      '欢迎来到至冬',
      '冰中雪影奥黛塔',
    ]);
    expect(queryLatest).toHaveBeenCalledTimes(1);
    expect(next).not.toHaveBeenCalled();
  });

  it('does not handle the removed manual redemption command', async () => {
    const dir = createTempDir();
    const middleware = vi.fn();
    const { puppeteer } = createPuppeteerHarness();
    const ctx = {
      baseDir: dir,
      database: createDatabase(),
      model: { extend: vi.fn() },
      server: { get: vi.fn(), post: vi.fn() },
      middleware,
      on: vi.fn(),
      puppeteer,
    };
    apply(ctx as never, {
      publicBaseUrl: 'https://genshin.example',
      credentialKekPath: join(dir, 'kek.key'),
      autoSignEnabled: false,
      allowedGroups: '100',
      naturalTriggerEnabled: true,
      naturalTriggerGroups: '100',
    });

    const send = vi.fn();
    const next = vi.fn();
    await middleware.mock.calls[0]?.[0]({
      platform: 'onebot',
      userId: '1405359129',
      channelId: 'group:100',
      guildId: '100',
      content: '原神兑换 GENSHIN2026',
      send,
    }, next);

    expect(send).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('returns gacha record images for bare and prefixed keywords in allowed groups', async () => {
    const dir = createTempDir();
    const database = createDatabase();
    const kek = loadOrCreateKek(join(dir, 'kek.key'));
    await seedCredential({ database, kek });
    const createGachaAuthKey = vi.spyOn(GenshinTakumiClient.prototype, 'createGachaAuthKey').mockResolvedValue({
      signType: 2,
      authkeyVer: 1,
      authkey: 'gacha-authkey-secret',
    });
    const fetchGachaLogPage = vi.spyOn(GenshinTakumiClient.prototype, 'fetchGachaLogPage').mockImplementation(async (_cookies, _role, _authKey, gachaType, endId) => {
      if (gachaType === '301' && endId === '0') {
        return { list: [gachaItem()] };
      }
      return { list: [] };
    });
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
      publicBaseUrl: 'https://genshin.example',
      credentialKekPath: join(dir, 'kek.key'),
      autoSignEnabled: false,
      gachaRequestIntervalMs: 1,
      allowedGroups: '100',
      naturalTriggerEnabled: false,
    });

    const handler = middleware.mock.calls[0]?.[0];
    const send = vi.fn();
    await handler({
      platform: 'onebot',
      userId: '1405359129',
      channelId: 'group:100',
      guildId: '100',
      content: '抽卡记录',
      send,
    }, vi.fn());
    await handler({
      platform: 'onebot',
      userId: '1405359129',
      channelId: 'group:100',
      guildId: '100',
      content: '原神抽卡记录',
      send,
    }, vi.fn());

    expect(send).toHaveBeenCalledTimes(2);
    expect(renderMessageContent(send.mock.calls[0]?.[0])).toContain('image/png');
    expect(renderMessageContent(send.mock.calls[1]?.[0])).toContain('image/png');
    expect(getNavigatedHtml()).toContain('原神抽卡记录');
    expect(getNavigatedHtml()).toContain('神里绫华');
    expect(createGachaAuthKey).toHaveBeenCalledTimes(2);
    expect(fetchGachaLogPage).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ uid: '100000001' }), expect.anything(), '301', '0');
  });

  it('blocks bare gacha records outside allowed groups before rendering', async () => {
    const dir = createTempDir();
    const database = createDatabase();
    const middleware = vi.fn();
    const { puppeteer } = createPuppeteerHarness();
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
      publicBaseUrl: 'https://genshin.example',
      credentialKekPath: join(dir, 'kek.key'),
      autoSignEnabled: false,
      allowedGroups: '100',
      naturalTriggerEnabled: false,
    });

    const handler = middleware.mock.calls[0]?.[0];
    const send = vi.fn();
    await handler({
      platform: 'onebot',
      userId: '1405359129',
      channelId: 'group:200',
      guildId: '200',
      content: '抽卡记录',
      send,
    }, vi.fn());

    expect(send).toHaveBeenCalledWith('当前群未开启原神功能。');
    expect(puppeteer.page).not.toHaveBeenCalled();
  });

  it('passes bare genshin keywords through outside natural trigger groups', async () => {
    const dir = createTempDir();
    const database = createDatabase();
    const middleware = vi.fn();
    const { puppeteer } = createPuppeteerHarness();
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
      publicBaseUrl: 'https://genshin.example',
      credentialKekPath: join(dir, 'kek.key'),
      autoSignEnabled: false,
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
      content: '原神绑定',
      send,
    }, next);

    expect(send).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
    expect(database.tables.get('genshin_bind_challenge') ?? []).toHaveLength(0);
  });

  it('accepts explicitly mentioned genshin keywords outside natural trigger groups', async () => {
    const dir = createTempDir();
    const database = createDatabase();
    const middleware = vi.fn();
    const { puppeteer } = createPuppeteerHarness();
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
      publicBaseUrl: 'https://genshin.example',
      credentialKekPath: join(dir, 'kek.key'),
      autoSignEnabled: false,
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
      content: '<at id="100000001"/> 原神绑定',
      stripped: { content: '原神绑定', atSelf: true },
      send,
    }, next);

    const reply = send.mock.calls[0]?.[0];
    expect(renderMessageContent(reply)).toContain('https://genshin.example/genshin/bind?token=');
    expect(next).not.toHaveBeenCalled();
    expect(database.tables.get('genshin_bind_challenge')?.[0]).toMatchObject({
      ownerKey: 'onebot:1405359129',
      channelId: 'group:100',
      status: 'created',
    });
  });

  it('blocks genshin keywords outside allowed groups before rendering the menu', async () => {
    const dir = createTempDir();
    const database = createDatabase();
    const middleware = vi.fn();
    const { puppeteer } = createPuppeteerHarness();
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
      publicBaseUrl: 'https://genshin.example',
      credentialKekPath: join(dir, 'kek.key'),
      autoSignEnabled: false,
      allowedGroups: '100',
      naturalTriggerEnabled: true,
      naturalTriggerGroups: '200',
    });

    const handler = middleware.mock.calls[0]?.[0];
    const send = vi.fn();
    await handler({
      platform: 'onebot',
      userId: '1405359129',
      channelId: 'group:200',
      guildId: '200',
      content: '原神',
      send,
    }, vi.fn());

    expect(send).toHaveBeenCalledWith('当前群未开启原神功能。');
    expect(puppeteer.page).not.toHaveBeenCalled();
  });

  it('allows genshin menu in private chats regardless of the group allowlist', async () => {
    const dir = createTempDir();
    const middleware = vi.fn();
    const { puppeteer } = createPuppeteerHarness();
    const ctx = {
      baseDir: dir,
      database: createDatabase(),
      model: { extend: vi.fn() },
      server: { get: vi.fn(), post: vi.fn() },
      middleware,
      on: vi.fn(),
      puppeteer,
    };

    apply(ctx as never, {
      publicBaseUrl: 'https://genshin.example',
      credentialKekPath: join(dir, 'kek.key'),
      autoSignEnabled: false,
      allowedGroups: '',
    });

    const handler = middleware.mock.calls[0]?.[0];
    const send = vi.fn();
    await handler({
      platform: 'onebot',
      userId: '1405359129',
      channelId: 'private:1405359129',
      isDirect: true,
      content: '原神',
      send,
    }, vi.fn());

    expect(renderMessageContent(send.mock.calls[0]?.[0])).toContain('image/png');
  });

  it('returns the current Genshin status card for a bound private-chat user', async () => {
    const dir = createTempDir();
    const database = createDatabase();
    const kek = loadOrCreateKek(join(dir, 'kek.key'));
    await seedCredential({ database, kek });
    vi.spyOn(GenshinTakumiClient.prototype, 'completeAccountTokens').mockImplementation(async (cookies) => ({
      ...cookies,
      account_id: '123456',
      cookie_token: 'cookie_token_secret',
      ltoken: 'ltoken_secret',
      ltuid: '123456',
    }));
    const fetchDailyNote = vi.spyOn(GenshinTakumiClient.prototype, 'fetchDailyNote').mockResolvedValue(dailyNote());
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
      publicBaseUrl: 'https://genshin.example',
      credentialKekPath: join(dir, 'kek.key'),
      autoSignEnabled: false,
      allowedGroups: '',
    });

    const handler = middleware.mock.calls[0]?.[0];
    const send = vi.fn();
    await handler({
      platform: 'onebot',
      userId: '1405359129',
      channelId: 'private:1405359129',
      isDirect: true,
      content: '原神状态',
      send,
    }, vi.fn());

    const reply = send.mock.calls[0]?.[0];
    expect(extractAtIds(reply)).toEqual(['1405359129']);
    expect(reply).toContainEqual(expect.objectContaining({
      type: 'img', attrs: expect.objectContaining({ src: expect.stringMatching(/^data:image\/png;base64,/) }),
    }));
    expect(getNavigatedHtml()).toContain('原神实时便笺');
    expect(getNavigatedHtml()).toContain('原粹树脂');
    expect(fetchDailyNote).toHaveBeenCalledWith(
      expect.objectContaining({ stoken: 'v2_secret' }),
      expect.objectContaining({ uid: '100000001' }),
      undefined,
    );
    const storedCredential = database.tables.get('genshin_credential')?.[0];
    const storedPayload = decryptEnvelopeJson<GenshinCredentialPayload>(
      String(storedCredential?.credentialCipher ?? ''),
      String(storedCredential?.credentialMeta ?? ''),
      credentialAad(String(storedCredential?.ownerKey ?? ''), Number(storedCredential?.id)),
      kek,
    );
    expect(storedPayload.cookies).toMatchObject({
      cookie_token: 'cookie_token_secret',
      ltoken: 'ltoken_secret',
      ltuid: '123456',
    });
  });

  it('does not persist the one-time status verification link in chat history', async () => {
    const dir = createTempDir();
    const database = createDatabase();
    const kek = loadOrCreateKek(join(dir, 'kek.key'));
    await seedCredential({ database, kek });
    vi.spyOn(GenshinTakumiClient.prototype, 'completeAccountTokens').mockImplementation(async (cookies) => ({
      ...cookies,
      account_id: '123456',
      cookie_token: 'cookie-token',
      ltoken: 'ltoken-value',
      ltuid: '123456',
    }));
    vi.spyOn(GenshinTakumiClient.prototype, 'fetchDailyNote').mockRejectedValue(new GenshinDailyNoteVerificationRequiredError({
      gt: 'geetest-id',
      challenge: 'geetest-challenge',
      path: '/game_record/app/genshin/api/index',
    }, 1034));
    const sendReply = vi.fn(async (session: any, input: any) => {
      await session.send(input.reply);
      return null;
    });
    const middleware = vi.fn();
    const { puppeteer } = createPuppeteerHarness();
    const ctx = {
      baseDir: dir,
      database,
      model: { extend: vi.fn() },
      server: { get: vi.fn(), post: vi.fn() },
      middleware,
      on: vi.fn(),
      puppeteer,
      nativeFeatureChat: {
        registerCapability: vi.fn(() => () => undefined),
        sendReply,
      },
    };
    apply(ctx as never, {
      publicBaseUrl: 'https://genshin.example',
      credentialKekPath: join(dir, 'kek.key'),
      autoSignEnabled: false,
      allowedGroups: '',
    });
    const send = vi.fn();
    await middleware.mock.calls[0]?.[0]({
      platform: 'onebot',
      userId: '1405359129',
      channelId: 'private:1405359129',
      isDirect: true,
      content: '原神状态',
      send,
    }, vi.fn());

    const replyText = renderMessageContent(send.mock.calls[0]?.[0]);
    const token = new URL(replyText.match(/https:\/\/genshin\.example\/\S+/)?.[0] ?? '').searchParams.get('token') ?? '';
    expect(token).not.toBe('');
    expect(sendReply.mock.calls[0]?.[1]).toMatchObject({
      includeReplyPayload: false,
      summary: '原神状态查询需要完成米游社人机验证；一次性链接未写入历史。',
    });
    expect(String(sendReply.mock.calls[0]?.[1]?.summary)).not.toContain(token);
  });

  it('requires the genshin allowlist to be explicitly configured', () => {
    const dir = createTempDir();
    const { puppeteer } = createPuppeteerHarness();
    const ctx = {
      baseDir: dir,
      database: createDatabase(),
      model: { extend: vi.fn() },
      server: { get: vi.fn(), post: vi.fn() },
      middleware: vi.fn(),
      on: vi.fn(),
      puppeteer,
    };

    expect(() => apply(ctx as never, {
      publicBaseUrl: 'https://genshin.example',
      credentialKekPath: join(dir, 'kek.key'),
      autoSignEnabled: false,
    })).toThrow('genshin.allowedGroups 必须显式配置');
  });

  it('renders the qr bind page', () => {
    const html = renderGenshinBindPage({
      qq: '1405359129',
      token: 'token',
      submitPath: '/genshin/bind/submit',
      statusPath: '/genshin/bind/status?token=token',
      qrImageDataUrl: 'data:image/png;base64,qr',
    });

    expect(html).toContain('米游社 App');
    expect(html).toContain('data-qr-status-path="/genshin/bind/status?token=token"');
    expect(html).toContain('data:image/png;base64,qr');
    expect(html).not.toContain('Cookie-Editor');
  });

  it('renders a copy button on the successful binding page', () => {
    const html = renderGenshinBindPage({
      qq: '1405359129',
      state: 'success',
      confirmCode: '123456',
      role: role(),
    });

    expect(html).toContain('data-copy-command="原神确认 123456"');
    expect(html).toContain('复制确认命令');
    expect(html).toContain('navigator.clipboard.writeText');
  });

  it('renders the Geetest status-verification page without exposing credentials', () => {
    const html = renderGenshinStatusVerificationPage({
      state: 'pending',
      token: 'one-time-token',
      submitPath: '/genshin/bind/status-verification/submit',
      gt: 'geetest-id',
      challenge: 'geetest-challenge',
    });

    expect(html).toContain('https://static.geetest.com/static/js/gt.0.5.2.js');
    expect(html).toContain("product: 'bind'");
    expect(html).toContain('name="token" value="one-time-token"');
    expect(html).toContain('验证通过后回到 QQ');
    expect(html).not.toContain('stoken');
    expect(html).not.toContain('cookie_token');
  });
});
