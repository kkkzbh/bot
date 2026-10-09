import { routeSms } from './sms-routing.mjs';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const CONTENT_TYPES = new Map([
  ['.css', 'text/css; charset=utf-8'],
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.png', 'image/png'],
  ['.webmanifest', 'application/manifest+json; charset=utf-8'],
]);

function sendJson(response, status, value) {
  const body = Buffer.from(JSON.stringify(value));
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
  });
  response.end(body);
}

async function readJson(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 64 * 1024) throw new Error('Request body is too large');
    chunks.push(chunk);
  }
  if (length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function createAgentServer({ webVpnController, academicAgent, notifier, publicDirectory }) {
  if (!webVpnController || typeof webVpnController.publicStatus !== 'function') {
    throw new Error('Primary WebVPN controller is required');
  }
  const csrfToken = randomBytes(32).toString('base64url');

  return createServer(async (request, response) => {
    setSecurityHeaders(response);
    try {
      const url = new URL(request.url, 'http://localhost');
      if (url.pathname === '/api/status' && request.method === 'GET') {
        sendJson(response, 200, {
          ...webVpnController.publicStatus(),
          academic: academicAgent.publicStatus(),
          csrfToken,
          vapidPublicKey: notifier.publicKey,
        });
        return;
      }

      const callbackMatch = /^\/([a-f0-9]{48,128})\/ingest$/.exec(url.pathname);
      if (callbackMatch && request.method === 'POST') {
        if (!academicAgent.matchesCallbackToken(callbackMatch[1])) throw new Error('CAS callback URL is invalid');
        const body = await readJson(request);
        const message = String(body.message ?? '');
        const destination = await routeSms(message, webVpnController, academicAgent);
        console.log(`[sms] callback accepted destination=${destination}`);
        sendJson(response, 200, {
          ok: true,
          status: webVpnController.publicStatus(),
          academic: academicAgent.publicStatus(),
        });
        return;
      }

      if (url.pathname === '/api/challenge/captcha-image' && request.method === 'GET') {
        const image = await webVpnController.client.getCaptchaImage();
        response.writeHead(200, {
          'content-type': image.contentType,
          'content-length': image.bytes.length,
          'cache-control': 'no-store',
        });
        response.end(image.bytes);
        return;
      }

      if (url.pathname === '/api/challenge/sms/background' && request.method === 'GET') {
        sendSliderAsset(response, webVpnController, 'background', url.searchParams.get('id'));
        return;
      }

      if (url.pathname === '/api/challenge/sms/piece' && request.method === 'GET') {
        sendSliderAsset(response, webVpnController, 'piece', url.searchParams.get('id'));
        return;
      }

      if (url.pathname.startsWith('/api/')) {
        requireMutationAuth(request, csrfToken);
        const body = await readJson(request);
        const result = await handleApi(url.pathname, body, webVpnController, academicAgent, notifier);
        sendJson(response, 200, {
          ok: true,
          status: webVpnController.publicStatus(),
          academic: academicAgent.publicStatus(),
          ...result,
        });
        return;
      }

      await serveStatic(url.pathname, response, publicDirectory);
    } catch (error) {
      sendJson(response, error instanceof SyntaxError ? 400 : 422, { ok: false, error: error.message });
    }
  });
}

function sendSliderAsset(response, agent, name, challengeId) {
  if (agent.challenge?.type !== 'sms_slider' || agent.challenge.id !== challengeId || !agent.slider) {
    sendJson(response, 409, { ok: false, error: 'SMS slider challenge has changed' });
    return;
  }
  const value = agent.slider[name];
  if (typeof value !== 'string') throw new Error('SMS slider asset is invalid');
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]*={0,2})$/.exec(value);
  if (!match) throw new Error('SMS slider asset is invalid');
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length === 0 || bytes.length > 2 * 1024 * 1024 || bytes.toString('base64') !== match[2]) {
    throw new Error('SMS slider asset is invalid');
  }
  response.writeHead(200, {
    'content-type': match[1],
    'content-length': bytes.length,
    'cache-control': 'private, max-age=300, immutable',
  });
  response.end(bytes);
}

async function handleApi(pathname, body, agent, academicAgent, notifier) {
  switch (pathname) {
    case '/api/push/subscribe':
      await notifier.subscribe(body.subscription);
      return;
    case '/api/push/test':
      await notifier.notify({ title: 'HBU WebVPN', body: 'iPhone 通知配置成功', url: '/', tag: 'hbu-test' });
      return;
    case '/api/challenge/captcha':
      await agent.submitCaptcha(String(body.code ?? '').trim());
      return;
    case '/api/challenge/sms/start':
      await agent.beginSmsChallenge();
      return;
    case '/api/challenge/sms/slider':
      await agent.submitSmsSlider({
        width: Number(body.width),
        elapsedMs: Number(body.elapsedMs),
        locations: body.locations,
      });
      return;
    case '/api/challenge/code':
      await agent.submitSecondFactor(String(body.code ?? '').trim());
      return;
    case '/api/challenge/confirm':
      await agent.confirmExistingLogin();
      return;
    case '/api/webvpn/login':
      await agent.restartLogin();
      return;
    case '/api/academic/login':
      await academicAgent.startLogin();
      return;
    case '/api/academic/resend':
      await academicAgent.startLogin({ resend: true });
      return;
    case '/api/academic/check':
      await academicAgent.check();
      return;
    case '/api/academic/code':
      await academicAgent.ingestSmsMessage(String(body.code ?? ''));
      return;
    case '/api/academic/callback-url':
      return { callbackUrl: academicAgent.callbackUrl() };
    default:
      throw new Error('Unknown API endpoint');
  }
}

function requireMutationAuth(request, csrfToken) {
  if (request.method !== 'POST') throw new Error('API mutation requires POST');
  if (request.headers['x-csrf-token'] !== csrfToken) throw new Error('Invalid CSRF token');
  const host = request.headers.host;
  const origin = request.headers.origin;
  if (!host || !origin || new URL(origin).host !== host) throw new Error('Invalid request origin');
}

async function serveStatic(requestPath, response, publicDirectory) {
  const relative = requestPath === '/' ? 'index.html' : requestPath.slice(1);
  const normalized = path.normalize(relative);
  if (normalized.startsWith('..') || path.isAbsolute(normalized)) throw new Error('Invalid path');
  const file = path.join(publicDirectory, normalized);
  try {
    const body = await fs.readFile(file);
    const extension = path.extname(file);
    response.writeHead(200, {
      'content-type': CONTENT_TYPES.get(extension) ?? 'application/octet-stream',
      'content-length': body.length,
      'cache-control': 'no-cache',
    });
    response.end(body);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    sendJson(response, 404, { error: 'Not found' });
  }
}

function setSecurityHeaders(response) {
  response.setHeader('content-security-policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  response.setHeader('referrer-policy', 'no-referrer');
  response.setHeader('x-content-type-options', 'nosniff');
  response.setHeader('x-frame-options', 'DENY');
  response.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');
}
