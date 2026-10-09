import { createServer } from 'node:http';
import { WebVpnSessionUnavailableError } from './agent.mjs';

const DEFAULT_TARGET = 'https://zhjw.hbu.cn/';
const DEFAULT_ALLOWED_TARGETS = [
  'https://zhjw.hbu.cn',
  'https://zhjw.hbu.edu.cn',
  'https://cas.hbu.edu.cn',
];
const MAX_REQUEST_BYTES = 8 * 1024 * 1024;
const REQUEST_HEADERS = new Set([
  'accept',
  'accept-language',
  'content-type',
  'if-modified-since',
  'if-none-match',
  'range',
  'user-agent',
  'x-requested-with',
]);
const RESPONSE_HEADERS = new Set([
  'accept-ranges',
  'cache-control',
  'content-disposition',
  'content-range',
  'content-type',
  'etag',
  'expires',
  'last-modified',
  'pragma',
  'vary',
]);
const TEXT_CONTENT_TYPES = [
  'application/javascript',
  'application/json',
  'application/xhtml+xml',
  'application/xml',
  'image/svg+xml',
  'text/',
];

class GatewayError extends Error {
  constructor(status, message, detail = message) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

export function createGatewayServer({
  agent,
  entrySession = null,
  publicOrigin,
  target = DEFAULT_TARGET,
  allowedTargets = DEFAULT_ALLOWED_TARGETS,
  onError = () => {},
}) {
  if (typeof onError !== 'function') throw new Error('Gateway error handler must be a function');
  if (entrySession !== null
    && (typeof entrySession?.prepare !== 'function'
      || typeof entrySession?.isUnavailable !== 'function'
      || typeof entrySession?.recoveryUrl !== 'function')) {
    throw new Error('Gateway entry session contract is invalid');
  }
  const gatewayOrigin = new URL(publicOrigin);
  if (gatewayOrigin.protocol !== 'https:' || gatewayOrigin.pathname !== '/' || gatewayOrigin.search || gatewayOrigin.hash) {
    throw new Error('Gateway public origin must be an HTTPS origin');
  }
  const logicalTarget = new URL(target);
  if (logicalTarget.protocol !== 'https:' || logicalTarget.username || logicalTarget.password || logicalTarget.hash) {
    throw new Error('Gateway target must be an HTTPS URL without credentials or a fragment');
  }
  const allowedLogicalOrigins = new Set(allowedTargets.map((value) => new URL(value).origin));
  if (!allowedLogicalOrigins.has(logicalTarget.origin)) {
    throw new Error('Gateway entry target must be included in the allowed targets');
  }

  return createServer(async (request, response) => {
    try {
      if (agent.phase !== 'connected') {
        if (typeof agent.sessionUnavailableError === 'function') throw agent.sessionUnavailableError();
        throw new GatewayError(503, 'HBU WebVPN session is not connected');
      }
      const url = new URL(request.url, gatewayOrigin);
      if (url.pathname === '/') {
        if (request.method === 'HEAD') {
          response.writeHead(204, { 'cache-control': 'no-store' });
          response.end();
          return;
        }
        if (request.method !== 'GET') {
          throw new GatewayError(405, 'Gateway root only supports GET and HEAD');
        }
        const prepared = entrySession ? await entrySession.prepare() : null;
        const preparedTarget = prepared?.target ? new URL(prepared.target) : logicalTarget;
        if (!allowedLogicalOrigins.has(preparedTarget.origin)) {
          throw new GatewayError(502, 'Prepared gateway target is outside the allowed origins');
        }
        for (const cookie of prepared?.cookies ?? []) {
          if (typeof cookie !== 'string' || cookie.length > 8192 || /[\r\n]/.test(cookie)) {
            throw new GatewayError(502, 'Prepared gateway cookie is invalid');
          }
          response.appendHeader('set-cookie', cookie);
        }
        const entry = new URL(agent.client.webVpnUrl(preparedTarget));
        response.writeHead(302, {
          location: `${entry.pathname}${entry.search}`,
          'cache-control': 'no-store',
        });
        response.end();
        return;
      }

      const allowedTargetRoots = targetRoots(agent.client, allowedLogicalOrigins);
      if (!isAllowedPath(url.pathname, allowedTargetRoots)) {
        if ((request.method === 'GET' || request.method === 'HEAD') && isEncodedResourcePath(url.pathname)) {
          response.writeHead(302, { location: '/', 'cache-control': 'no-store' });
          response.end();
          return;
        }
        throw new GatewayError(404, 'Gateway path is outside the academic system');
      }
      if (!['GET', 'HEAD', 'POST'].includes(request.method)) {
        throw new GatewayError(405, 'Gateway method is not allowed');
      }

      const headers = forwardRequestHeaders(request.headers, gatewayOrigin, agent.client.baseUrl);
      const clientCookies = parseCookies(request.headers.cookie);
      const body = request.method === 'POST' ? await readBody(request) : undefined;
      const performRequest = () => agent.requestWithSession(
        (client) => client.requestWebVpnPath(`${url.pathname}${url.search}`, {
          method: request.method,
          headers,
          body,
          clientCookies,
        }),
        (candidate) => isExpiredRedirect(candidate, agent.client, allowedLogicalOrigins, allowedTargetRoots),
      );
      const result = entrySession ? await entrySession.run(performRequest) : await performRequest();
      await sendUpstreamResponse({
        request,
        response,
        result,
        client: agent.client,
        gatewayOrigin,
        allowedLogicalOrigins,
        allowedTargetRoots,
      });
    } catch (error) {
      const unavailable = error instanceof WebVpnSessionUnavailableError;
      const entryUnavailable = entrySession?.isUnavailable(error) === true;
      const status = error instanceof GatewayError ? error.status : unavailable || entryUnavailable ? 503 : 502;
      if (status >= 500) onError(error);
      if (entryUnavailable && (request.method === 'GET' || request.method === 'HEAD')) {
        const verificationUrl = entrySession.recoveryUrl(gatewayOrigin);
        response.writeHead(303, {
          location: String(verificationUrl),
          'cache-control': 'no-store',
        });
        response.end();
        return;
      }
      if (unavailable && error.challenge && isTopLevelNavigation(request)) {
        const verificationUrl = managementUrl(gatewayOrigin, 'return');
        response.writeHead(303, {
          location: verificationUrl.href,
          'cache-control': 'no-store',
        });
        response.end();
        return;
      }
      const message = error instanceof GatewayError || unavailable || entryUnavailable
        ? error.message
        : 'HBU academic gateway request failed';
      sendText(response, status, message);
    }
  });
}

function managementUrl(gatewayOrigin, returnParameter) {
  const verificationUrl = new URL('/', gatewayOrigin);
  verificationUrl.port = '';
  verificationUrl.searchParams.set(returnParameter, gatewayOrigin.href);
  return verificationUrl;
}

function targetRoots(client, allowedLogicalOrigins) {
  return [...allowedLogicalOrigins].flatMap((logicalOrigin) => (
    ['https:', 'http:'].map((protocol) => {
      const target = new URL(logicalOrigin);
      target.protocol = protocol;
      return new URL(client.webVpnUrl(target)).pathname;
    })
  ));
}

function isAllowedPath(pathname, allowedTargetRoots) {
  return allowedTargetRoots.some((root) => pathname.startsWith(root)) || pathname.startsWith('/wengine-vpn/');
}

function isEncodedResourcePath(pathname) {
  return /^\/https?(?:-\d+)?\/[0-9a-f]{32,}(?:\/|$)/i.test(pathname);
}

function isTopLevelNavigation(request) {
  return (request.method === 'GET' || request.method === 'HEAD')
    && request.headers['sec-fetch-dest'] === 'document';
}

function forwardRequestHeaders(source, gatewayOrigin, webVpnOrigin) {
  const headers = {};
  for (const [name, value] of Object.entries(source)) {
    if (REQUEST_HEADERS.has(name) && typeof value === 'string') headers[name] = value;
  }
  if (source.origin) {
    const origin = new URL(source.origin);
    if (origin.origin !== gatewayOrigin.origin) throw new GatewayError(403, 'Gateway request origin is invalid');
    headers.origin = webVpnOrigin.origin;
  }
  if (source.referer) {
    const referer = new URL(source.referer);
    if (referer.origin !== gatewayOrigin.origin) throw new GatewayError(403, 'Gateway request referer is invalid');
    headers.referer = new URL(`${referer.pathname}${referer.search}`, webVpnOrigin).href;
  }
  return headers;
}

function parseCookies(value) {
  if (!value) return [];
  return value.split(';').map((part) => {
    const separator = part.indexOf('=');
    if (separator <= 0) throw new GatewayError(400, 'Gateway cookie header is invalid');
    return [part.slice(0, separator).trim(), part.slice(separator + 1).trim()];
  });
}

async function readBody(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > MAX_REQUEST_BYTES) throw new GatewayError(413, 'Gateway request body is too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function sendUpstreamResponse({
  request,
  response,
  result,
  client,
  gatewayOrigin,
  allowedLogicalOrigins,
  allowedTargetRoots,
}) {
  const headers = {};
  for (const [name, value] of result.response.headers) {
    if (RESPONSE_HEADERS.has(name.toLowerCase())) headers[name] = value;
  }
  const location = result.response.headers.get('location');
  if (location) {
    headers.location = mapLocation(location, result.resourceUrl, client, allowedLogicalOrigins, allowedTargetRoots);
  }
  const allowedOrigin = result.response.headers.get('access-control-allow-origin');
  if (allowedOrigin === client.baseUrl.origin) headers['access-control-allow-origin'] = gatewayOrigin.origin;
  for (const cookie of result.clientSetCookies) response.appendHeader('set-cookie', rewriteCookie(cookie));

  let body = Buffer.from(await result.response.arrayBuffer());
  const contentType = result.response.headers.get('content-type') ?? '';
  if (isTextContent(contentType)) {
    body = replaceBytes(body, Buffer.from(client.baseUrl.origin), Buffer.from(gatewayOrigin.origin));
  }
  headers['content-length'] = body.length;
  response.writeHead(result.response.status, headers);
  response.end(request.method === 'HEAD' ? undefined : body);
}

function mapLocation(value, resourceUrl, client, allowedLogicalOrigins, allowedTargetRoots) {
  let location = new URL(value, resourceUrl);
  const logicalOrigin = canonicalAllowedOrigin(location, allowedLogicalOrigins);
  if (logicalOrigin) {
    location = new URL(client.webVpnUrl(new URL(
      `${location.pathname}${location.search}${location.hash}`,
      logicalOrigin,
    )));
  }
  if (location.origin !== client.baseUrl.origin || !isAllowedPath(location.pathname, allowedTargetRoots)) {
    throw new GatewayError(
      502,
      'Academic system redirected outside the gateway boundary',
      `Academic redirect ${location.href} is outside ${allowedTargetRoots.join(', ')}`,
    );
  }
  return `${location.pathname}${location.search}${location.hash}`;
}

function canonicalAllowedOrigin(location, allowedLogicalOrigins) {
  if (location.username || location.password || location.port) return null;
  if (location.protocol !== 'http:' && location.protocol !== 'https:') return null;
  const target = new URL(location);
  target.protocol = 'https:';
  return allowedLogicalOrigins.has(target.origin) ? target.origin : null;
}

function isExpiredRedirect(result, client, allowedLogicalOrigins, allowedTargetRoots) {
  const location = result.response.headers.get('location');
  if (!location) return false;
  try {
    mapLocation(location, result.resourceUrl, client, allowedLogicalOrigins, allowedTargetRoots);
    return false;
  } catch (error) {
    if (error instanceof GatewayError && error.status === 502) return true;
    throw error;
  }
}

function rewriteCookie(value) {
  return value
    .split(';')
    .filter((part) => !/^\s*domain=/i.test(part))
    .join(';');
}

function isTextContent(value) {
  const contentType = value.split(';', 1)[0].trim().toLowerCase();
  return TEXT_CONTENT_TYPES.some((candidate) => (
    candidate.endsWith('/') ? contentType.startsWith(candidate) : contentType === candidate
  ));
}

function replaceBytes(source, search, replacement) {
  const chunks = [];
  let start = 0;
  let match = source.indexOf(search, start);
  if (match === -1) return source;
  while (match !== -1) {
    chunks.push(source.subarray(start, match), replacement);
    start = match + search.length;
    match = source.indexOf(search, start);
  }
  chunks.push(source.subarray(start));
  return Buffer.concat(chunks);
}

function sendText(response, status, message) {
  const body = Buffer.from(message);
  response.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
  });
  response.end(body);
}
