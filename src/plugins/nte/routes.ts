import { randomBytes } from 'node:crypto';
import type { Context } from 'koishi';
import { z } from 'zod';
import { errorDiagnostic, safeError } from './errors.js';
import type { NteBindingState } from './contracts.js';
import { renderNteBindPage } from './web.js';

interface BindingService {
  bindingState(token: string): Promise<NteBindingState>;
  sendSms(token: string, phone: string): Promise<void>;
  login(token: string, phone: string, smsCode: string): Promise<NteBindingState>;
  selectRole(token: string, roleId: string): Promise<{ confirmCode: string }>;
}
const tokenSchema = z.string().min(20).max(128).regex(/^[A-Za-z0-9_-]+$/);
const baseBody = z.object({ token: tokenSchema });
const smsBody = baseBody.extend({ phone: z.string().regex(/^1[3-9]\d{9}$/) }).strict();
const loginBody = smsBody.extend({ smsCode: z.string().regex(/^\d{4,8}$/) }).strict();
const selectBody = baseBody.extend({ roleId: z.string().regex(/^\d{1,24}$/) }).strict();

export function registerNteRoutes(ctx: Context, service: BindingService, options: { bindPath: string; publicBaseUrl: string }): void {
  const origin = new URL(options.publicBaseUrl).origin;
  const host = new URL(options.publicBaseUrl).host;
  const base = options.bindPath;
  const api = `${base}/api`;
  ctx.server.get(base, async koa => {
    secureHeaders(koa);
    if (koa.host !== host) { koa.status = 404; return; }
    const token = tokenSchema.safeParse(koa.query.token);
    if (!token.success) { koa.status = 400; koa.body = '绑定链接无效，请回到 QQ 发送“异环绑定”。'; return; }
    try {
      await service.bindingState(token.data);
      const nonce = randomBytes(18).toString('base64url');
      koa.set('Content-Security-Policy', `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`);
      koa.type = 'html';
      koa.body = renderNteBindPage({ token: token.data, apiBasePath: api, nonce });
    } catch (error) { koa.status = 400; koa.type = 'text'; koa.body = safeError(error); }
  });
  ctx.server.get(`${api}/state`, async koa => {
    secureHeaders(koa);
    if (koa.host !== host) { koa.status = 404; return; }
    try {
      const token = tokenSchema.parse(koa.query.token);
      koa.body = { ok: true, ...await service.bindingState(token) };
    } catch (error) { koa.status = 400; koa.body = { ok: false, message: safeError(error) }; }
  });
  const actions = {
    sms: async (body: unknown) => { const value = smsBody.parse(body); await service.sendSms(value.token, value.phone); return {}; },
    login: async (body: unknown) => { const value = loginBody.parse(body); return service.login(value.token, value.phone, value.smsCode); },
    select: async (body: unknown) => { const value = selectBody.parse(body); return service.selectRole(value.token, value.roleId); },
  };
  for (const [action, run] of Object.entries(actions)) ctx.server.post(`${api}/${action}`, async koa => {
    secureHeaders(koa);
    if (koa.host !== host) { koa.status = 404; return; }
    if (koa.get('origin') !== origin || !koa.is('application/json')) {
      koa.status = 403; koa.body = { ok: false, message: '请从绑定页面提交验证。' }; return;
    }
    try {
      const input = await requestBody(koa);
      koa.body = { ok: true, ...await run(input) };
    } catch (error) {
      koa.status = 400;
      koa.body = { ok: false, message: safeError(error) };
      ctx.logger('nte').warn('绑定请求失败 stage=%s reason=%s', action, errorDiagnostic(error));
    }
  });
}

function secureHeaders(koa: { set(name: string, value: string): unknown }): void {
  koa.set('Cache-Control', 'no-store');
  koa.set('Referrer-Policy', 'no-referrer');
  koa.set('X-Content-Type-Options', 'nosniff');
  koa.set('X-Frame-Options', 'DENY');
}
async function requestBody(koa: { request: { body?: unknown }; req: AsyncIterable<Buffer | string> }): Promise<unknown> {
  if (koa.request.body !== undefined) {
    if (Buffer.byteLength(JSON.stringify(koa.request.body)) > 4096) throw new Error('请求内容过长。');
    return koa.request.body;
  }
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of koa.req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += buffer.length;
    if (length > 4096) throw new Error('请求内容过长。');
    chunks.push(buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
