import { createRequire } from 'node:module';
import { once } from 'node:events';
import type { Context } from 'koishi';
import { expect, it, vi } from 'vitest';
import { registerNteRoutes } from '../../../src/plugins/nte/routes.js';
import type { NteBindingState } from '../../../src/plugins/nte/contracts.js';

const require = createRequire(import.meta.url);
const { Context: KoishiContext } = require('koishi') as { Context: new () => Context };
const { default: Server } = require('@koishijs/plugin-server');
const token = 'a'.repeat(43);

it('serves a protected binding page and admits only same-origin validated API requests', async () => {
  const ctx = new KoishiContext();
  ctx.plugin(Server, { host: '127.0.0.1', port: 0 });
  const state: NteBindingState = { status: 'created', expiresAt: Date.now() + 60_000, roles: [] };
  const service = {
    bindingState: vi.fn(async (value: string) => {
      if (value !== token) throw new Error('绑定链接已过期。');
      return state;
    }),
    sendSms: vi.fn(async () => {}),
    login: vi.fn(async () => ({ ...state, status: 'role_selecting' as const })),
    selectRole: vi.fn(async () => ({ confirmCode: '123456' })),
  };
  try {
    await ctx.start();
    await ctx.lifecycle.flush();
    const listening = once(ctx.server._http, 'listening');
    ctx.server._http.listen(0, '127.0.0.1');
    await listening;
    const address = ctx.server._http.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP server');
    const origin = `http://127.0.0.1:${address.port}`;
    registerNteRoutes(ctx, service, { bindPath: '/nte/bind', publicBaseUrl: origin });
    const post = (action: string, body: unknown, requestOrigin = origin) => fetch(`${origin}/nte/bind/api/${action}`, {
      method: 'POST', headers: { origin: requestOrigin, 'content-type': 'application/json' }, body: JSON.stringify(body),
    });

    const page = await fetch(`${origin}/nte/bind?token=${token}`);
    expect(page.status).toBe(200);
    expect(page.headers.get('cache-control')).toBe('no-store');
    expect(page.headers.get('referrer-policy')).toBe('no-referrer');
    expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    const html = await page.text();
    expect(html).toContain('绑定塔吉多账号');
    const nonce = /script-src 'nonce-([^']+)'/.exec(page.headers.get('content-security-policy')!)![1];
    expect(html).toContain(`<script nonce="${nonce}">`);
    expect((await fetch(`${origin}/nte/bind?token=invalid`)).status).toBe(400);
    expect((await fetch(`${origin}/nte/bind?token=${'b'.repeat(43)}`)).status).toBe(400);
    const unrelated = await fetch(`${origin}/unrelated`);
    expect(unrelated.status).toBe(404);

    expect((await post('sms', { token, phone: '13800138000' }, 'https://evil.example')).status).toBe(403);
    expect((await post('sms', { token, phone: '123' })).status).toBe(400);
    expect((await post('sms', { token, phone: '13800138000', extra: 'unexpected' })).status).toBe(400);
    expect((await post('sms', { token, phone: '13800138000', extra: 'x'.repeat(5000) })).status).toBe(400);
    expect(service.sendSms).not.toHaveBeenCalled();
    expect(await (await post('sms', { token, phone: '13800138000' })).json()).toEqual({ ok: true });
    expect(service.sendSms).toHaveBeenCalledExactlyOnceWith(token, '13800138000');
    expect(await (await post('login', { token, phone: '13800138000', smsCode: '123456' })).json()).toMatchObject({ ok: true, status: 'role_selecting' });
    expect(await (await post('select', { token, roleId: '100001' })).json()).toEqual({ ok: true, confirmCode: '123456' });
    expect(service.selectRole).toHaveBeenCalledExactlyOnceWith(token, '100001');
    expect(await (await fetch(`${origin}/nte/bind/api/state?token=${token}`)).json()).toMatchObject({ ok: true, status: 'created' });
  } finally { await ctx.stop(); }
});
