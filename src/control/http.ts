import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { createAdminStaticHandler } from './static.js';
import { AdminAccessPolicy, AdminHttpError, createRequestId } from '../plugins/shared/internal-access-policy.js';
import { adminLogsQuerySchema } from '../admin/contracts/logs.js';
import type { ApplicationControl } from './application.js';

export function createControlServer(options: {
  application: Pick<ApplicationControl, 'status' | 'run' | 'logs'>;
  accessPolicy: AdminAccessPolicy;
  assetDir: string;
  upstreamPort: number;
}) {
  const staticHandler = createAdminStaticHandler({
    assetDir: options.assetDir,
    accessPolicy: options.accessPolicy,
    logger: { warn: console.warn },
  });
  function authenticate(req: IncomingMessage) {
    options.accessPolicy.assertAuthenticatedTransport({
      host: req.headers.host ?? '',
      remoteAddress: req.socket.remoteAddress ?? '',
      tailscaleUserLogin: String(req.headers['tailscale-user-login'] ?? ''),
    });
  }
  function json(res: ServerResponse, status: number, body: unknown) {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  }
  const server = createServer(async (req, res) => {
    try {
      const path = new URL(req.url ?? '/', 'http://localhost').pathname;
      if (path === '/api/admin/v1/logs') {
        authenticate(req);
        if (req.method !== 'GET') throw new AdminHttpError(405, 'bad_request', '此操作需要 GET。');
        const input = adminLogsQuerySchema.safeParse(Object.fromEntries(new URL(req.url!, 'http://localhost').searchParams));
        if (!input.success) throw new AdminHttpError(400, 'bad_request', '日志查询参数无效。');
        json(res, 200, await options.application.logs(input.data));
        return;
      }
      if (path === '/api/admin/v1/application' || path === '/api/admin/v1/application/action') {
        authenticate(req);
        if (path.endsWith('/action')) {
          if (req.method !== 'POST') throw new AdminHttpError(405, 'bad_request', '此操作需要 POST。');
          options.accessPolicy.assertMutationOrigin(String(req.headers.origin ?? ''));
          let body = '';
          for await (const chunk of req) {
            body += chunk.toString();
            if (Buffer.byteLength(body) > 1024) throw new AdminHttpError(413, 'bad_request', '请求内容过大。');
          }
          let input: unknown;
          try { input = JSON.parse(body); } catch { throw new AdminHttpError(400, 'bad_request', '请求必须是 JSON。'); }
          if (!input || typeof input !== 'object' || !('action' in input)
            || Object.keys(input).length !== 1
            || !['start', 'stop', 'restart'].includes(String(input.action))) {
            throw new AdminHttpError(400, 'bad_request', '请选择启动、停止或重启。');
          }
          json(res, 200, await options.application.run((input as { action: 'start' | 'stop' | 'restart' }).action));
        } else {
          if (req.method !== 'GET') throw new AdminHttpError(405, 'bad_request', '此操作需要 GET。');
          json(res, 200, await options.application.status());
        }
        return;
      }
      const adminHost = options.accessPolicy.allowedHosts.has((req.headers.host ?? '').toLowerCase());
      const assetRoute = path === '/' || path === '/index.html' || path.startsWith('/assets/')
        || /^\/(runtime|intelligence|extensions|system)(\/|$)/.test(path)
        || /^\/(manifest.webmanifest|icon[^/]*)$/.test(path);
      if (assetRoute && adminHost) {
        const ctx: any = {
          path, method: req.method, host: req.headers.host, req,
          get: (key: string) => req.headers[key.toLowerCase()],
          set: (key: string, value: string) => res.setHeader(key, value),
        };
        await staticHandler(ctx);
        res.statusCode = ctx.status;
        if (ctx.type) res.setHeader('content-type', ctx.type);
        if (ctx.body instanceof Readable) {
          ctx.body.on('error', () => res.destroy());
          ctx.body.pipe(res);
        }
        else res.end(ctx.body == null ? undefined : JSON.stringify(ctx.body));
        return;
      }
      const upstream = httpRequest({
        host: '127.0.0.1', port: options.upstreamPort,
        method: req.method, path: req.url, headers: req.headers,
      }, (response) => {
        res.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(res);
        response.on('error', () => res.destroy());
      });
      upstream.on('error', (error: NodeJS.ErrnoException) => {
        if (res.headersSent) { res.destroy(); return; }
        json(res, 503, { error: {
          code: 'service_unavailable', message: 'QQBot 运行接口不可用，请在服务管理中检查状态。',
          requestId: createRequestId(), details: { stage: 'connect_runtime', providerCode: error.code },
        } });
      });
      req.on('aborted', () => upstream.destroy());
      res.on('close', () => { if (!res.writableFinished) upstream.destroy(); });
      req.pipe(upstream);
    } catch (error) {
      const requestId = createRequestId();
      if (!(error instanceof AdminHttpError)) console.error('[control]', requestId, error);
      json(res, error instanceof AdminHttpError ? error.status : 500, { error: {
        code: error instanceof AdminHttpError ? error.code : 'internal_error',
        message: error instanceof AdminHttpError ? error.message : 'QQBot 控制操作失败，请检查管理服务日志。',
        requestId,
        ...(error instanceof AdminHttpError && error.details ? { details: error.details } : {}),
      } });
    }
  });
  server.on('upgrade', (req, socket, head) => {
    try { authenticate(req); } catch { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return; }
    const upstream = httpRequest({ host: '127.0.0.1', port: options.upstreamPort, path: req.url, headers: req.headers });
    upstream.on('upgrade', (response, peer, upstreamHead) => {
      socket.write(`HTTP/1.1 ${response.statusCode} ${response.statusMessage}\r\n`);
      for (let i = 0; i < response.rawHeaders.length; i += 2) socket.write(`${response.rawHeaders[i]}: ${response.rawHeaders[i + 1]}\r\n`);
      socket.write('\r\n');
      if (upstreamHead.length) socket.write(upstreamHead);
      if (head.length) peer.write(head);
      socket.pipe(peer).pipe(socket);
      peer.on('error', () => socket.destroy());
      socket.on('error', () => peer.destroy());
      socket.on('close', () => peer.destroy());
      peer.on('close', () => socket.destroy());
    });
    upstream.on('response', (response) => { response.resume(); socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n'); });
    upstream.on('error', () => socket.destroy());
    upstream.end();
  });
  return server;
}
