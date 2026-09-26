import './hbu-jw-fixture.js';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { HbuJwCourseGuidanceService } from '../src/plugins/hbu-jw/course-guidance.js';
import {
  HbuJwHttpClient
} from '../src/plugins/hbu-jw/jw-client.js';
import type {
  SerializedCookieJar
} from '../src/plugins/hbu-jw/types.js';
import { apply, cookieJar, createDatabase, createPuppeteerHarness, createTempDir, extractAtIds, renderMessageContent } from './hbu-jw-fixture.js';

describe('hbu-jw plugin integration / routes', () => {
  it('registers platform setup pages and the device webhook endpoint', async () => {
    const dir = createTempDir();
    const server = { get: vi.fn(), post: vi.fn() };
    const ctx = {
      baseDir: dir,
      database: createDatabase(),
      model: { extend: vi.fn() },
      server,
      middleware: vi.fn(),
      on: vi.fn(),
    };
    apply(ctx as never, {
      publicBaseUrl: 'https://jw.example',
      credentialKekPath: join(dir, 'kek.key'),
      allowedGroups: '100',
    });

    const iosHandler = server.get.mock.calls.find(([path]) => path === '/jw/automation/ios')?.[1];
    const iosCtx: any = { set: vi.fn() };
    iosHandler(iosCtx);
    expect(iosCtx.status).toBe(200);
    expect(String(iosCtx.body)).toContain('iPhone 验证码自动转发');
    expect(server.get.mock.calls.some(([path]) => path === '/jw/automation/android')).toBe(true);
    expect(server.post.mock.calls.some(([path]) => path === '/jw/automation/ingest/:token')).toBe(true);
  });

  it('keeps guidance authorization on the triggering message and requires validation before final delivery', async () => {
    vi.spyOn(HbuJwCourseGuidanceService.prototype, 'assertBound').mockResolvedValue(undefined);
    const dir = createTempDir();
    const database = createDatabase();
    const middleware = vi.fn();
    const { puppeteer } = createPuppeteerHarness();
    const registeredTools: Array<{ authorization: (session: Record<string, unknown>) => boolean }> = [];
    const registerTool = vi.fn((_name: string, tool: { authorization: (session: Record<string, unknown>) => boolean }) => {
      registeredTools.push(tool);
      return () => undefined;
    });
    const eventHandlers = new Map<string, Array<(...args: any[]) => unknown>>();
    const on = vi.fn((event: string, handler: () => unknown) => {
      const handlers = eventHandlers.get(event) ?? [];
      handlers.push(handler);
      eventHandlers.set(event, handlers);
    });
    const ctx = {
      baseDir: dir,
      database,
      model: { extend: vi.fn() },
      server: { get: vi.fn(), post: vi.fn() },
      middleware,
      on,
      puppeteer,
      chatluna: {
        platform: { registerTool },
        registerAllowReplyResolver: vi.fn(() => () => undefined),
      },
      chatluna_storage: { createTempFile: vi.fn() },
    };

    apply(ctx as never, {
      bindPagePath: '/jw/bind',
      publicBaseUrl: 'https://bot.example',
      credentialKekPath: join(dir, 'kek.key'),
      allowedGroups: '100',
      naturalTriggerEnabled: true,
      naturalTriggerGroups: '100',
    });


    const session = {
      platform: 'onebot',
      userId: '1405359129',
      channelId: 'group:100',
      guildId: '100',
      messageId: 'message-1',
      content: '选课指导',
    };
    const next = vi.fn(async () => {
      expect(registeredTools.map((tool) => tool.authorization(session))).toEqual([true, true, true]);
      expect(registeredTools.map((tool) => tool.authorization({ ...session, messageId: 'message-2' })))
        .toEqual([false, false, false]);
      const validate = eventHandlers.get('qqbot/validate-final-reply')![0];
      expect(() => validate(session)).toThrow();
      return 'agent-result';
    });

    await expect(middleware.mock.calls[0]?.[0](session, next)).resolves.toBe('agent-result');

  });

  it('registers the three guidance tools and blocks an unbound guidance keyword before Agent handoff', async () => {
    const dir = createTempDir();
    const database = createDatabase();
    const middleware = vi.fn();
    const { puppeteer } = createPuppeteerHarness();
    const registerTool = vi.fn((_name: string, _tool: unknown) => () => undefined);
    const registerAllowReplyResolver = vi.fn(() => () => undefined);
    const ctx = {
      baseDir: dir,
      database,
      model: { extend: vi.fn() },
      server: { get: vi.fn(), post: vi.fn() },
      middleware,
      on: vi.fn(),
      puppeteer,
      chatluna: { platform: { registerTool }, registerAllowReplyResolver },
      chatluna_storage: { createTempFile: vi.fn() },
    };

    apply(ctx as never, {
      bindPagePath: '/jw/bind',
      publicBaseUrl: 'https://bot.example',
      credentialKekPath: join(dir, 'kek.key'),
      allowedGroups: '100',
      naturalTriggerEnabled: true,
      naturalTriggerGroups: '100',
    });

    expect(registerTool.mock.calls.map((call) => call[0])).toEqual([
      'hbu_jw_course_guidance_context',
      'hbu_jw_course_offerings',
      'hbu_jw_validate_course_recommendation',
    ]);

    const next = vi.fn();
    const send = vi.fn();
    await middleware.mock.calls[0]?.[0]({
      platform: 'onebot',
      userId: '1405359129',
      channelId: 'private:1405359129',
      isDirect: true,
      content: '选课指导',
      send,
    }, next);

    expect(next).not.toHaveBeenCalled();
    expect(renderMessageContent(send.mock.calls[0]?.[0])).toContain('教务绑定');
  });

  it.each(['教务', '教务系统'])('returns the academic affairs menu for the %s keyword in allowed groups', async (keyword) => {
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
      content: keyword,
      send,
    }, vi.fn());

    const reply = send.mock.calls[0]?.[0];
    expect(extractAtIds(reply)).toEqual(['1405359129']);
    expect(reply).toContainEqual(expect.objectContaining({
      type: 'img', attrs: expect.objectContaining({ src: expect.stringMatching(/^data:image\/png;base64,/) }),
    }));
    expect(getNavigatedHtml()).toContain('教务功能菜单');
    expect(getNavigatedHtml()).toContain('匿名成绩');
    expect(getNavigatedHtml()).toContain('考试安排');
    expect(database.tables.get('hbu_jw_bind_challenge') ?? []).toHaveLength(0);
  });

  it('registers tables, routes, and the exact binding keyword middleware', async () => {
    const dir = createTempDir();
    const database = createDatabase();
    const middleware = vi.fn();
    const server = {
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
    };

    apply(ctx as never, {
      bindPagePath: '/jw/bind',
      publicBaseUrl: 'https://bot.example',
      credentialKekPath: join(dir, 'kek.key'),
      allowedGroups: '100',
      naturalTriggerEnabled: true,
      naturalTriggerGroups: '100',
    });

    expect(ctx.model.extend).toHaveBeenCalledWith('hbu_jw_bind_challenge', expect.anything(), expect.anything());
    expect(server.get).toHaveBeenCalledWith('/jw/bind', expect.any(Function));
    expect(server.post).toHaveBeenCalledWith('/jw/bind/submit', expect.any(Function));
    const handler = middleware.mock.calls[0]?.[0];
    const send = vi.fn();
    await handler({
      platform: 'onebot',
      userId: '1405359129',
      channelId: 'group:100',
      guildId: '100',
      content: '教务绑定',
      send,
    }, vi.fn());

    const reply = send.mock.calls[0]?.[0];
    const text = renderMessageContent(reply);
    expect(extractAtIds(reply)).toEqual(['1405359129']);
    expect(text).not.toContain('@1405359129');
    expect(text).toContain('https://bot.example/jw/bind?token=');
    expect(text).toContain('网页登录成功后，页面会显示 6 位确认码');
    expect(text).toContain('教务确认 <确认码>');
    expect(database.tables.get('hbu_jw_bind_challenge')?.[0]).toMatchObject({
      ownerKey: 'onebot:1405359129',
      channelId: 'group:100',
      status: 'created',
    });
  });

  it('redirects successful credential submissions to the GET bind success page', async () => {
    vi.spyOn(HbuJwHttpClient.prototype, 'beginLogin').mockResolvedValue({
      kind: 'authenticated',
      cookieJar: cookieJar(),
    });
    const dir = createTempDir();
    const database = createDatabase();
    const middleware = vi.fn();
    const server = {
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
    };

    apply(ctx as never, {
      bindPagePath: '/jw/bind',
      publicBaseUrl: 'https://bot.example',
      credentialKekPath: join(dir, 'kek.key'),
      allowedGroups: '100',
      naturalTriggerEnabled: true,
      naturalTriggerGroups: '100',
    });

    const keywordHandler = middleware.mock.calls[0]?.[0];
    const send = vi.fn();
    await keywordHandler({
      platform: 'onebot',
      userId: '1405359129',
      channelId: 'group:100',
      guildId: '100',
      content: '教务绑定',
      send,
    }, vi.fn());
    const token = new URL(renderMessageContent(send.mock.calls[0]?.[0]).match(/https:\/\/bot\.example\S+/)?.[0] ?? '').searchParams.get('token') ?? '';
    expect(token).toMatch(/\S/);

    const postHandler = server.post.mock.calls.find(([path]) => path === '/jw/bind/submit')?.[1];
    const postHeaders = new Map<string, string>();
    const postCtx: any = {
      request: {
        body: {
          token,
          username: 'student-1',
          password: 'secret-password',
          persistCredentialConsent: 'yes',
        },
      },
      set: vi.fn((name: string, value: string) => postHeaders.set(name.toLowerCase(), value)),
    };
    await postHandler(postCtx);

    expect(postCtx.status).toBe(303);
    expect(postHeaders.get('location')).toBe(`/jw/bind?token=${encodeURIComponent(token)}`);
    expect(postHeaders.get('cache-control')).toBe('no-store');
    expect(postCtx.body).toBe('');

    const repeatedPostHeaders = new Map<string, string>();
    const repeatedPostCtx: any = {
      request: {
        body: {
          token,
          username: 'student-1',
          password: 'secret-password',
          persistCredentialConsent: 'yes',
        },
      },
      set: vi.fn((name: string, value: string) => repeatedPostHeaders.set(name.toLowerCase(), value)),
    };
    await postHandler(repeatedPostCtx);

    expect(repeatedPostCtx.status).toBe(303);
    expect(repeatedPostHeaders.get('location')).toBe(`/jw/bind?token=${encodeURIComponent(token)}`);
    expect(repeatedPostHeaders.get('cache-control')).toBe('no-store');
    expect(String(repeatedPostCtx.body ?? '')).not.toContain('已经提交过账号密码');

    const getHandler = server.get.mock.calls.find(([path]) => path === '/jw/bind')?.[1];
    const getHeaders = new Map<string, string>();
    const getCtx: any = {
      query: { token },
      set: vi.fn((name: string, value: string) => getHeaders.set(name.toLowerCase(), value)),
    };
    await getHandler(getCtx);

    expect(getCtx.status).toBe(200);
    expect(getHeaders.get('cache-control')).toBe('no-store');
    expect(String(getCtx.body)).toContain('教务登录验证成功');
    expect(String(getCtx.body)).toMatch(/教务确认 \d{6}/);
    expect(String(getCtx.body)).not.toContain('<form class="form"');
  });

  it('redirects duplicate submissions while credential validation is pending', async () => {
    let markLoginStarted!: () => void;
    const loginStarted = new Promise<void>((resolve) => {
      markLoginStarted = resolve;
    });
    let resolveLogin!: (value: { kind: 'authenticated'; cookieJar: SerializedCookieJar }) => void;
    const loginResult = new Promise<{ kind: 'authenticated'; cookieJar: SerializedCookieJar }>((resolve) => {
      resolveLogin = resolve;
    });
    vi.spyOn(HbuJwHttpClient.prototype, 'beginLogin').mockImplementation(async () => {
      markLoginStarted();
      return loginResult;
    });
    const dir = createTempDir();
    const database = createDatabase();
    const middleware = vi.fn();
    const server = {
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
    };

    apply(ctx as never, {
      bindPagePath: '/jw/bind',
      publicBaseUrl: 'https://bot.example',
      credentialKekPath: join(dir, 'kek.key'),
      allowedGroups: '100',
      naturalTriggerEnabled: true,
      naturalTriggerGroups: '100',
    });

    const keywordHandler = middleware.mock.calls[0]?.[0];
    const send = vi.fn();
    await keywordHandler({
      platform: 'onebot',
      userId: '1405359129',
      channelId: 'group:100',
      guildId: '100',
      content: '教务绑定',
      send,
    }, vi.fn());
    const token = new URL(renderMessageContent(send.mock.calls[0]?.[0]).match(/https:\/\/bot\.example\S+/)?.[0] ?? '').searchParams.get('token') ?? '';
    expect(token).toMatch(/\S/);

    const postHandler = server.post.mock.calls.find(([path]) => path === '/jw/bind/submit')?.[1];
    const requestBody = {
      token,
      username: 'student-1',
      password: 'secret-password',
      persistCredentialConsent: 'yes',
    };
    const firstPostHeaders = new Map<string, string>();
    const firstPostCtx: any = {
      request: { body: requestBody },
      set: vi.fn((name: string, value: string) => firstPostHeaders.set(name.toLowerCase(), value)),
    };
    const firstPost = postHandler(firstPostCtx);
    await loginStarted;

    const repeatedPostHeaders = new Map<string, string>();
    const repeatedPostCtx: any = {
      request: { body: requestBody },
      set: vi.fn((name: string, value: string) => repeatedPostHeaders.set(name.toLowerCase(), value)),
    };
    await postHandler(repeatedPostCtx);

    expect(repeatedPostCtx.status).toBe(303);
    expect(repeatedPostHeaders.get('location')).toBe(`/jw/bind?token=${encodeURIComponent(token)}`);
    expect(repeatedPostHeaders.get('cache-control')).toBe('no-store');
    expect(String(repeatedPostCtx.body ?? '')).not.toContain('已经提交过账号密码');

    const getHandler = server.get.mock.calls.find(([path]) => path === '/jw/bind')?.[1];
    const pendingGetHeaders = new Map<string, string>();
    const pendingGetCtx: any = {
      query: { token },
      set: vi.fn((name: string, value: string) => pendingGetHeaders.set(name.toLowerCase(), value)),
    };
    await getHandler(pendingGetCtx);
    expect(pendingGetCtx.status).toBe(200);
    expect(pendingGetHeaders.get('cache-control')).toBe('no-store');
    expect(String(pendingGetCtx.body)).toContain('正在验证统一认证账号');
    expect(String(pendingGetCtx.body)).not.toContain('<form class="form"');

    resolveLogin({ kind: 'authenticated', cookieJar: cookieJar() });
    await firstPost;
    expect(firstPostCtx.status).toBe(303);
    expect(firstPostHeaders.get('cache-control')).toBe('no-store');
  });

  it('explains the confirm command when the confirmation code is missing', async () => {
    const dir = createTempDir();
    const middleware = vi.fn();
    const ctx = {
      baseDir: dir,
      database: createDatabase(),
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
      content: '教务确认',
      send,
    }, next);

    expect(send).toHaveBeenCalledWith('请发送完整确认命令：教务确认 <6位确认码>。确认码会在网页登录成功后的页面上显示。');
    expect(next).not.toHaveBeenCalled();
  });

  it('does not expose a chat command for CAS SMS codes', async () => {
    const dir = createTempDir();
    const middleware = vi.fn();
    const ctx = {
      baseDir: dir,
      database: createDatabase(),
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
      content: '教务验证码',
      send,
    }, next);

    expect(send).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalled();
  });
});
