import { AcademicTransactionError } from './academic-coordinator.mjs';
import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { WebVpnSessionUnavailableError } from './agent.mjs';
import { CasAcademicUnavailableError } from './cas-agent.mjs';

const MAX_REQUEST_BYTES = 1024 * 1024;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const ALLOWED_HEADERS = new Set([
  'accept',
  'content-type',
  'logintoken',
  'loginusertoken',
  'origin',
  'referer',
  'token',
  'vcodes',
  'x-requested-with',
]);
const OMITTED_RESPONSE_HEADERS = new Set([
  'connection',
  'content-encoding',
  'content-length',
  'keep-alive',
  'location',
  'set-cookie',
  'transfer-encoding',
]);

class BrokerError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function createBrokerServer({
  agent,
  academicAgent,
  coordinator,
  token,
  onError = () => {},
  allowedOrigins = [
    'https://zhjw.hbu.cn',
    'https://zhjw.hbu.edu.cn',
    'https://cas.hbu.edu.cn',
  ],
}) {
  if (!Buffer.isBuffer(token) || token.length !== 32) {
    throw new Error('Broker token must be 32 bytes');
  }
  if (!coordinator) throw new Error('Academic coordinator is required');
  const expectedAuthorization = Buffer.from(`Bearer ${token.toString('base64url')}`, 'utf8');
  const originSet = new Set(allowedOrigins.map((origin) => new URL(origin).origin));
  const academicOriginSet = new Set([
    'https://zhjw.hbu.cn',
    'https://zhjw.hbu.edu.cn',
  ]);

  return createServer(async (request, response) => {
    try {
      requireAuthorization(request.headers.authorization, expectedAuthorization);
      if (request.method === 'POST' && request.url === '/v1/captcha/solve') {
        if (!academicAgent) {
          throw new BrokerError(503, 'captcha_solver_unavailable', 'CAS captcha solver is not configured');
        }
        const body = await readJson(request);
        const result = await academicAgent.solveCaptcha(requireCaptchaContent(body.content));
        sendJson(response, 200, { ok: true, result });
        return;
      }
      if (request.method === 'POST' && request.url === '/v1/academic/transactions') {
        const body = await readJson(request);
        const controller = new AbortController();
        response.on('close', () => { if (!response.writableEnded) controller.abort(); });
        const id = await coordinator.acquire(requireSessionKey(body.studentId), requireCasCookies(body.casCookies), controller.signal);
        if (controller.signal.aborted) { await coordinator.finish(id, false); return; }
        sendJson(response, 200, { ok: true, transactionId: id });
        return;
      }
      if (request.method === 'POST' && request.url === '/v1/academic/transactions/finish') {
        const body = await readJson(request);
        await coordinator.finish(body.transactionId);
        sendJson(response, 200, { ok: true });
        return;
      }
      const usesCasSession = request.url === '/v1/cas/fetch';
      if (request.method !== 'POST' || (request.url !== '/v1/fetch' && !usesCasSession)) {
        throw new BrokerError(404, 'not_found', 'Broker endpoint not found');
      }
      if (usesCasSession && agent.phase !== 'connected') {
        throw agent.sessionUnavailableError();
      }
      if (usesCasSession && !academicAgent) {
        throw new BrokerError(503, 'academic_cas_session_unavailable', 'CAS academic session is not configured');
      }
      const body = await readJson(request);
      const webVpnSessionKey = usesCasSession ? requireSessionKey(body.webVpnSessionKey) : coordinator.requireLease(body.transactionId).studentId;
      if (usesCasSession && webVpnSessionKey !== academicAgent.expectedStudentId) {
        throw new BrokerError(403, 'cas_session_owner_mismatch', 'CAS broker session owner is invalid');
      }
      const target = requireTarget(body.targetUrl, usesCasSession ? academicOriginSet : originSet);
      const method = requireMethod(body.method);
      const headers = requireHeaders(body.headers);
      const requestBody = decodeRequestBody(body.bodyBase64, method);
      if (usesCasSession && Object.hasOwn(body, 'cookies')) {
        throw new BrokerError(400, 'cas_cookies_forbidden', 'CAS broker requests cannot provide cookies');
      }
      const result = usesCasSession
        ? await academicAgent.requestAcademicResource(target, {
            method,
            headers,
            body: requestBody,
          })
        : await coordinator.execute(
          body.transactionId,
          () => agent.requestWithSession(
          (client) => client.requestResource(target, {
            method,
            headers,
            body: requestBody,
            clientCookies: requireCookies(body.cookies),
          }),
          (candidate) => candidate.redirect?.kind === 'webvpn_session_expired',
          ),
        );
      const upstreamResponse = usesCasSession ? result : {
        status: result.response.status,
        headers: Object.fromEntries(result.response.headers.entries()),
        body: Buffer.from(await result.response.arrayBuffer()),
        redirect: result.redirect,
      };
      const bytes = Buffer.from(upstreamResponse.body);
      if (bytes.length > MAX_RESPONSE_BYTES) {
        throw new BrokerError(502, 'response_too_large', 'Broker response exceeded the size limit');
      }
      const responseHeaders = {};
      for (const [name, value] of Object.entries(upstreamResponse.headers)) {
        if (!OMITTED_RESPONSE_HEADERS.has(name.toLowerCase())) responseHeaders[name] = value;
      }
      if (upstreamResponse.redirect?.kind === 'logical_academic_redirect') {
        responseHeaders.location = upstreamResponse.redirect.location;
      } else if (upstreamResponse.redirect?.kind === 'unexpected_external_redirect') {
        throw new BrokerError(
          502,
          'unexpected_resource_redirect',
          `stage=resource_redirect status=${upstreamResponse.status} origin=${upstreamResponse.redirect.originClass} path=${upstreamResponse.redirect.path}`,
        );
      }
      sendJson(response, 200, {
        ok: true,
        status: upstreamResponse.status,
        url: target.href,
        headers: responseHeaders,
        setCookies: usesCasSession ? [] : result.clientSetCookies,
        bodyBase64: bytes.toString('base64'),
      });
    } catch (error) {
      onError(error);
      const unavailable = error instanceof WebVpnSessionUnavailableError || error instanceof AcademicTransactionError;
      const casUnavailable = error instanceof CasAcademicUnavailableError;
      const status = error instanceof BrokerError ? error.status : unavailable || casUnavailable ? 503 : 502;
      const code = error instanceof BrokerError
        ? error.code
        : unavailable || casUnavailable
          ? error.code
          : 'broker_request_failed';
      const message = error instanceof BrokerError || unavailable || casUnavailable
        ? error.message
        : 'HBU WebVPN broker request failed';
      sendJson(response, status, {
        ok: false,
        code,
        message,
        ...(unavailable && error.stage ? { stage: error.stage } : {}),
        ...(unavailable && Number.isInteger(error.upstreamStatus) ? { upstreamStatus: error.upstreamStatus } : {}),
        ...(unavailable && error.retryable ? { retryable: true } : {}),
        ...(unavailable && error.challenge ? { challenge: error.challenge } : {}),
      });
    }
  });
}

function requireSessionKey(value) {
  if (typeof value !== 'string' || !/^\d{8,20}$/.test(value)) {
    throw new BrokerError(400, 'invalid_webvpn_session_key', 'WebVPN session key is invalid');
  }
  return value;
}

function requireCasCookies(value) {
  if (!Array.isArray(value) || value.length > 64) {
    throw new BrokerError(400, 'invalid_cas_cookies', 'CAS cookies are invalid');
  }
  return value.map((cookie) => {
    if (!cookie || typeof cookie !== 'object' || Array.isArray(cookie)) {
      throw new BrokerError(400, 'invalid_cas_cookies', 'CAS cookies are invalid');
    }
    const name = cookie.name;
    const cookieValue = cookie.value;
    if (typeof name !== 'string' || /^(?:wengine_|wrdvpn)/i.test(name)
      || !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)
      || typeof cookieValue !== 'string' || cookieValue.length > 4096 || /[\0\r\n;]/.test(cookieValue)) {
      throw new BrokerError(400, 'invalid_cas_cookies', 'CAS cookies are invalid');
    }
    return [name, cookieValue];
  });
}

function requireCaptchaContent(value) {
  if (typeof value !== 'string' || value.length > 512 * 1024 || !/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]*={0,2}$/.test(value)) {
    throw new BrokerError(400, 'invalid_captcha', 'CAS captcha image is invalid');
  }
  return value;
}

function requireAuthorization(value, expected) {
  const actual = Buffer.from(typeof value === 'string' ? value : '', 'utf8');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new BrokerError(401, 'unauthorized', 'Broker authorization failed');
  }
}

async function readJson(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > MAX_REQUEST_BYTES) throw new BrokerError(413, 'request_too_large', 'Broker request exceeded the size limit');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new BrokerError(400, 'invalid_json', 'Broker request must be valid JSON');
  }
}

function requireTarget(value, allowedOrigins) {
  let target;
  try {
    target = new URL(value);
  } catch {
    throw new BrokerError(400, 'invalid_target', 'Broker target URL is invalid');
  }
  if (target.username || target.password || target.protocol !== 'https:' || !allowedOrigins.has(target.origin)) {
    throw new BrokerError(403, 'target_forbidden', 'Broker target origin is not allowed');
  }
  target.hash = '';
  return target;
}

function requireMethod(value) {
  const method = String(value ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'POST') {
    throw new BrokerError(405, 'method_forbidden', 'Broker method is not allowed');
  }
  return method;
}

function requireHeaders(value) {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new BrokerError(400, 'invalid_headers', 'Broker headers are invalid');
  }
  const headers = {};
  for (const [rawName, rawValue] of Object.entries(value)) {
    const name = rawName.toLowerCase();
    if (!ALLOWED_HEADERS.has(name) || typeof rawValue !== 'string' || /[\0\r\n]/.test(rawValue)) {
      throw new BrokerError(400, 'invalid_headers', 'Broker headers are invalid');
    }
    headers[name] = rawValue;
  }
  return headers;
}

function requireCookies(value) {
  if (!Array.isArray(value) || value.length > 128) {
    throw new BrokerError(400, 'invalid_cookies', 'Broker cookies are invalid');
  }
  return value.map((cookie) => {
    if (!cookie || typeof cookie !== 'object' || Array.isArray(cookie)) {
      throw new BrokerError(400, 'invalid_cookies', 'Broker cookies are invalid');
    }
    const name = cookie.name;
    const cookieValue = cookie.value;
    if (typeof name !== 'string' || !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) {
      throw new BrokerError(400, 'invalid_cookies', 'Broker cookie name is invalid');
    }
    if (typeof cookieValue !== 'string' || cookieValue.length > 4096 || /[\0\r\n;]/.test(cookieValue)) {
      throw new BrokerError(400, 'invalid_cookies', 'Broker cookie value is invalid');
    }
    return [name, cookieValue];
  });
}

function decodeRequestBody(value, method) {
  if (method === 'GET') {
    if (value !== undefined && value !== '') throw new BrokerError(400, 'unexpected_body', 'GET broker request cannot contain a body');
    return undefined;
  }
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) {
    throw new BrokerError(400, 'invalid_body', 'Broker request body is invalid');
  }
  const body = Buffer.from(value, 'base64');
  if (body.toString('base64') !== value || body.length > MAX_REQUEST_BYTES / 2) {
    throw new BrokerError(400, 'invalid_body', 'Broker request body is invalid');
  }
  return body;
}

function sendJson(response, status, value) {
  const body = Buffer.from(JSON.stringify(value));
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
  });
  response.end(body);
}
