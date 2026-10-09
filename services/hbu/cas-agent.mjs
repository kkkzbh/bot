import crypto, { randomUUID, timingSafeEqual } from 'node:crypto';
import { EventEmitter } from 'node:events';

const CAS_ORIGIN = 'https://cas.hbu.edu.cn';
const CAS_SERVICE = 'https://zhjw.hbu.cn/login';
const ACADEMIC_ENTRY = 'https://zhjw.hbu.cn/index.jsp';
const ACADEMIC_IDENTITY = 'https://zhjw.hbu.cn/student/rollManagement/rollInfo/index';
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const RESEND_DELAY_MS = 60 * 1000;
const RSA_MODULUS_HEX = '00b5eeb166e069920e80bebd1fea4829d3d1f3216f2aabe79b6c47a3c18dcee5fd22c2e7ac519cab59198ece036dcf289ea8201e2a0b9ded307f8fb704136eaeb670286f5ad44e691005ba9ea5af04ada5367cd724b5a26fdb5120cc95b6431604bd219c6b7d83a6f8f24b43918ea988a76f93c333aa5a20991493d4eb1117e7b1';
const ALLOWED_COOKIE_ORIGINS = new Set([
  CAS_ORIGIN,
  'https://zhjw.hbu.cn',
  'https://zhjw.hbu.edu.cn',
]);

const publicKey = crypto.createPublicKey({
  key: {
    kty: 'RSA',
    n: bigintBytes(RSA_MODULUS_HEX).toString('base64url'),
    e: bigintBytes('010001').toString('base64url'),
  },
  format: 'jwk',
});

export class CasAcademicUnavailableError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CasAcademicUnavailableError';
    this.code = 'academic_cas_session_unavailable';
  }
}

export class CasAcademicAgent extends EventEmitter {
  constructor({
    webVpnAgent,
    coordinator,
    captchaSolver,
    sessionStore,
    expectedStudentId,
    mobile,
    callbackToken,
    callbackPublicOrigin,
  }) {
    super();
    if (typeof expectedStudentId !== 'string' || !/^\d{8,20}$/.test(expectedStudentId)) {
      throw new Error('CAS expected student ID is invalid');
    }
    if (!/^1\d{10}$/.test(mobile)) throw new Error('CAS mobile number is invalid');
    if (typeof callbackToken !== 'string' || !/^[a-f0-9]{48,128}$/.test(callbackToken)) throw new Error('CAS callback token is invalid');
    const publicOrigin = new URL(callbackPublicOrigin);
    if (publicOrigin.protocol !== 'https:' || publicOrigin.pathname !== '/' || publicOrigin.search || publicOrigin.hash) {
      throw new Error('CAS callback public origin must be an HTTPS origin');
    }
    this.webVpnAgent = webVpnAgent;
    this.coordinator = coordinator;
    this.captchaSolver = captchaSolver;
    this.sessionStore = sessionStore;
    this.expectedStudentId = expectedStudentId;
    this.mobile = mobile;
    this.callbackToken = callbackToken;
    this.callbackPublicOrigin = publicOrigin.origin;
    this.cookies = new Map();
    this.phase = 'starting';
    this.message = '正在检查教务登录态';
    this.recognition = null;
    this.smsSentAt = null;
    this.resendAvailableAt = null;
    this.authenticatedAt = null;
    this.lastCheckAt = null;
    this.callbackAttempts = 0;
    this.lastCallbackAt = null;
    this.lastCallbackStatus = null;
    this.academic = null;
    this.activeChallenge = null;
    this.operation = Promise.resolve();
  }

  async initialize() {
    const persisted = await this.sessionStore.load();
    this.restoreCookies(persisted.cookies);
    this.authenticatedAt = persisted.authenticatedAt;
    return this.runExclusive(async () => {
      if (await this.checkAcademicSession()) return;
      if (await this.tryReuseCasSession()) return;
      this.setState('idle', '教务登录态已失效，请重新登录 CAS');
    });
  }

  publicStatus() {
    this.expireChallenge();
    return {
      phase: this.phase,
      message: this.message,
      maskedPhone: maskPhone(this.mobile),
      recognition: this.recognition,
      smsSentAt: this.smsSentAt,
      resendAvailableAt: this.resendAvailableAt,
      authenticatedAt: this.authenticatedAt,
      lastCheckAt: this.lastCheckAt,
      callbackAttempts: this.callbackAttempts,
      lastCallbackAt: this.lastCallbackAt,
      lastCallbackStatus: this.lastCallbackStatus,
      academic: this.academic,
    };
  }

  callbackUrl() {
    return `${this.callbackPublicOrigin}/${this.callbackToken}/ingest`;
  }

  matchesCallbackToken(value) {
    if (typeof value !== 'string' || value.length !== this.callbackToken.length) return false;
    return timingSafeEqual(Buffer.from(value), Buffer.from(this.callbackToken));
  }

  solveCaptcha(content) {
    return this.captchaSolver.solve(content);
  }

  async startLogin({ resend = false } = {}) {
    return this.runExclusive(async () => {
      try {
        this.expireChallenge();
        if (['sending', 'validating_sms', 'authenticating_cas', 'opening_academic'].includes(this.phase)) {
          throw new Error('CAS 登录正在进行，请勿重复操作');
        }
        if (resend) {
          if (this.phase !== 'awaiting_sms' || !this.activeChallenge) throw new Error('当前没有可重新发送的 CAS 验证码');
          if (Date.now() < new Date(this.resendAvailableAt).getTime()) throw new Error('请等待倒计时结束后重新发送');
        } else {
          if (await this.checkAcademicSession()) return;
          if (await this.tryReuseCasSession()) return;
        }
        await this.sendSmsChallenge();
      } catch (error) {
        if (this.phase !== 'awaiting_sms') this.setState('error', error.message);
        throw error;
      }
    });
  }

  async check() {
    return this.runExclusive(async () => {
      if (await this.checkAcademicSession()) return;
      if (await this.tryReuseCasSession()) return;
      this.setState('idle', '教务登录态已失效，请重新登录 CAS');
    });
  }

  async requestAcademicResource(targetUrl, options = {}) {
    return this.runExclusive(async () => {
      await this.ensureAcademicReady({ force: true });
      let response = await this.fetchResource(targetUrl, options);
      if (!isUnauthenticatedAcademicResponse(response)) return response;

      this.academic = null;
      await this.ensureAcademicReady({ force: true });
      response = await this.fetchResource(targetUrl, options);
      if (isUnauthenticatedAcademicResponse(response)) {
        this.academic = null;
        this.setState('idle', 'CAS session 未能建立可用的教务登录态');
        throw new CasAcademicUnavailableError(this.message);
      }
      return response;
    });
  }

  async prepareBrowserSession() {
    return this.runExclusive(async () => {
      this.expireChallenge();
      if (this.phase === 'awaiting_sms' && this.activeChallenge) {
        throw new CasAcademicUnavailableError(this.message);
      }
      if (['sending', 'validating_sms', 'authenticating_cas', 'opening_academic'].includes(this.phase)) {
        throw new CasAcademicUnavailableError('CAS 登录正在进行');
      }

      if (await this.checkAcademicSession()) return;
      if (await this.tryReuseCasSession()) return;
      await this.sendSmsChallenge();
      throw new CasAcademicUnavailableError(this.message);
    });
  }

  async ingestSmsMessage(message) {
    return this.runExclusive(async () => {
      this.expireChallenge();
      this.callbackAttempts += 1;
      this.lastCallbackAt = new Date().toISOString();
      if (this.phase !== 'awaiting_sms' || !this.activeChallenge) {
        this.lastCallbackStatus = '当前没有等待中的 CAS 短信验证';
        throw new Error(this.lastCallbackStatus);
      }
      const code = extractSmsCode(message);
      this.setState('validating_sms', '已收到 iPhone 回传，正在校验 CAS 短信验证码');
      try {
        const response = await this.fetchResource(`${CAS_ORIGIN}/lyuapServer/sms/validateCode`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: CAS_ORIGIN,
            referer: casLoginUrl(),
          },
          body: Buffer.from(JSON.stringify({ mobile: this.mobile, code })),
        });
        const payload = parseJson(response.body, 'CAS SMS validation');
        if (response.status !== 200 || payload?.meta?.success !== true || !payload?.data) {
          throw new Error(`CAS 拒绝短信验证码：HTTP ${response.status}`);
        }
        this.activeChallenge = null;
        await this.authenticateWithTemporaryCredential(payload.data);
        this.lastCallbackStatus = 'CAS 登录和教务系统访问成功';
      } catch (error) {
        if (this.phase === 'validating_sms') this.setState('awaiting_sms', error.message);
        else this.setState('error', error.message);
        this.lastCallbackStatus = error.message;
        throw error;
      }
    });
  }

  canIngestSmsMessage() {
    this.expireChallenge();
    return this.phase === 'awaiting_sms' && this.activeChallenge !== null;
  }

  fail(error) {
    this.activeChallenge = null;
    this.setState('error', error.message);
  }

  async sendSmsChallenge() {
    this.setState('sending', '正在识别 CAS 图片验证码');
    this.recognition = null;
    this.smsSentAt = null;
    this.resendAvailableAt = null;
    this.callbackAttempts = 0;
    this.lastCallbackAt = null;
    this.lastCallbackStatus = null;
    const requestedUid = randomUUID();
    try {
      const captchaResponse = await this.fetchResource(
        `${CAS_ORIGIN}/lyuapServer/kaptcha?uid=${encodeURIComponent(requestedUid)}`,
      );
      if (captchaResponse.status !== 200) throw new Error(`CAS 图片验证码返回 HTTP ${captchaResponse.status}`);
      const captcha = parseJson(captchaResponse.body, 'CAS captcha');
      if (typeof captcha.uid !== 'string' || typeof captcha.content !== 'string') throw new Error('CAS 图片验证码响应无效');
      const recognition = await this.captchaSolver.solve(captcha.content);
      this.recognition = recognition;
      this.setState('sending', '已在本机识别图片验证码，正在发送 CAS 短信');
      const smsResponse = await this.fetchResource(`${CAS_ORIGIN}/lyuapServer/login/mobile/generateCode`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: CAS_ORIGIN,
          referer: casLoginUrl(),
          token: encryptRsa(`lyasp${Date.now()}`),
        },
        body: Buffer.from(JSON.stringify({
          mobile: this.mobile,
          username: this.mobile,
          module: '3',
          code: String(recognition.answer),
          id: captcha.uid,
        })),
      });
      const payload = parseJson(smsResponse.body, 'CAS SMS request');
      if (smsResponse.status !== 200 || payload?.meta?.success !== true) {
        throw new Error(`CAS 短信发送失败：${payload?.meta?.message ?? `HTTP ${smsResponse.status}`}`);
      }
      this.activeChallenge = { createdAt: Date.now() };
      this.smsSentAt = new Date().toISOString();
      this.resendAvailableAt = new Date(Date.now() + RESEND_DELAY_MS).toISOString();
      this.setState('awaiting_sms', `验证码已发送至 ${maskPhone(this.mobile)}，等待 iPhone 自动回传`);
    } catch (error) {
      this.activeChallenge = null;
      this.setState('error', error.message);
      throw error;
    }
  }

  async authenticateWithTemporaryCredential(data) {
    const username = String(data?.userName ?? '').replace(/\s+/g, '');
    const password = String(data?.passWord ?? '').replace(/\s+/g, '');
    if (!username || !password) throw new Error('CAS 短信登录响应缺少临时凭据');
    this.setState('authenticating_cas', '短信验证码有效，正在换取 CAS service ticket');
    const response = await this.fetchResource(`${CAS_ORIGIN}/lyuapServer/v1/tickets`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
        origin: CAS_ORIGIN,
        referer: casLoginUrl(),
      },
      body: Buffer.from(new URLSearchParams({
        username,
        password,
        service: CAS_SERVICE,
        loginType: '2',
      }).toString()),
    });
    const payload = parseJson(response.body, 'CAS ticket');
    if (response.status !== 200 && response.status !== 201) throw new Error(`CAS ticket 返回 HTTP ${response.status}`);
    if (payload?.data && typeof payload.data === 'object' && payload.data.code) {
      throw new Error(`CAS ticket 需要额外处理：${payload.data.code}`);
    }
    if (typeof payload.ticket !== 'string' || payload.ticket.length === 0) throw new Error('CAS ticket 响应缺少 service ticket');
    if (typeof payload.tgt === 'string' && payload.tgt.length > 0) {
      this.setCookie(CAS_ORIGIN, 'CASTGC', payload.tgt);
      this.setCookie(CAS_ORIGIN, 'session', '1');
    }
    const target = new URL(CAS_SERVICE);
    target.searchParams.set('ticket', payload.ticket);
    await this.openAcademic(target.href);
  }

  async tryReuseCasSession() {
    this.setState('authenticating_cas', '正在复用已保存的 CAS session');
    const ticket = await this.requestServiceTicket();
    if (!ticket) return false;
    const target = new URL(CAS_SERVICE);
    target.searchParams.set('ticket', ticket);
    await this.openAcademic(target.href);
    return true;
  }

  async requestServiceTicket() {
    const tgt = this.cookies.get(CAS_ORIGIN)?.get('CASTGC');
    if (!tgt) return null;
    const response = await this.fetchResource(
      `${CAS_ORIGIN}/lyuapServer/v1/tickets/${encodeURIComponent(tgt)}`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
          origin: CAS_ORIGIN,
          referer: casLoginUrl(),
        },
        body: Buffer.from(new URLSearchParams({ service: CAS_SERVICE, loginToken: 'loginToken' }).toString()),
      },
    );
    if (response.status !== 200) {
      await this.clearCasSession();
      return null;
    }
    const ticket = parseTicketText(response.body, response.contentType);
    if (ticket) return ticket;
    await this.clearCasSession();
    return null;
  }

  async clearCasSession() {
    const bucket = this.cookies.get(CAS_ORIGIN);
    const removedTgt = bucket?.delete('CASTGC') ?? false;
    const removedSession = bucket?.delete('session') ?? false;
    if (removedTgt || removedSession) await this.persist();
  }

  async clearAcademicSession() {
    let changed = this.academic !== null || this.authenticatedAt !== null;
    for (const origin of ['https://zhjw.hbu.cn', 'https://zhjw.hbu.edu.cn']) {
      const bucket = this.cookies.get(origin);
      if (bucket && bucket.size > 0) {
        bucket.clear();
        changed = true;
      }
    }
    this.academic = null;
    this.authenticatedAt = null;
    if (changed) await this.persist();
  }

  async checkAcademicSession() {
    this.lastCheckAt = new Date().toISOString();
    const response = await this.fetchResource(ACADEMIC_ENTRY);
    if (response.status !== 200) {
      await this.clearAcademicSession();
      return false;
    }
    const html = decodePage(response.body, response.contentType);
    if (!isAuthenticatedAcademicHtml(html)) {
      await this.clearAcademicSession();
      return false;
    }
    const identityResponse = await this.fetchResource(ACADEMIC_IDENTITY, {
      headers: { referer: ACADEMIC_ENTRY },
    });
    if (identityResponse.status !== 200 || isUnauthenticatedAcademicResponse(identityResponse)) {
      await this.clearAcademicSession();
      return false;
    }
    const identityHtml = decodePage(identityResponse.body, identityResponse.contentType);
    const studentId = readAcademicProfileField(identityHtml, '学号');
    if (studentId !== this.expectedStudentId) {
      await this.clearAcademicSession();
      return false;
    }
    const title = pageTitle(html) || 'URP综合教务系统首页';
    this.academic = {
      status: 200,
      title,
      finalUrl: ACADEMIC_ENTRY,
      studentId,
    };
    this.authenticatedAt ??= new Date().toISOString();
    await this.persist();
    this.setState('ready', 'CAS 与教务系统登录态有效');
    return true;
  }

  async ensureAcademicReady({ force = false } = {}) {
    if (!force && this.phase === 'ready' && this.academic?.studentId === this.expectedStudentId) return;
    if (await this.checkAcademicSession()) return;
    if (await this.tryReuseCasSession()) return;
    this.academic = null;
    this.setState('idle', 'CAS session 已失效，请在控制页重新完成短信登录');
    throw new CasAcademicUnavailableError(this.message);
  }

  async openAcademic(initialUrl) {
    this.setState('opening_academic', 'CAS 已认证，正在打开教务系统');
    let currentUrl = initialUrl;
    const redirects = [];
    for (let count = 0; count <= 8; count += 1) {
      const response = await this.fetchResource(currentUrl, {
        headers: { accept: 'text/html,application/xhtml+xml' },
      });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        if (response.redirect?.kind !== 'logical_academic_redirect' || !response.redirect.location) {
          throw new Error(`教务系统返回无法处理的重定向：${response.redirect?.kind ?? 'unknown'}`);
        }
        currentUrl = response.redirect.location;
        redirects.push(sanitizeUrl(currentUrl));
        continue;
      }
      if (response.status !== 200) throw new Error(`教务系统返回 HTTP ${response.status}`);
      const html = decodePage(response.body, response.contentType);
      const title = pageTitle(html);
      const finalUrl = sanitizeUrl(currentUrl);
      if (new URL(finalUrl).origin === CAS_ORIGIN || /统一身份认证/.test(title)) {
        throw new Error(`教务系统仍然返回 CAS 登录页：${finalUrl}`);
      }
      if (!await this.checkAcademicSession()) {
        throw new Error('CAS ticket 未建立可用的教务登录态');
      }
      this.academic = {
        ...this.academic,
        landingStatus: response.status,
        landingTitle: title,
        landingUrl: finalUrl,
        redirectCount: redirects.length,
        redirects,
      };
      this.authenticatedAt = new Date().toISOString();
      await this.persist();
      this.setState('ready', 'CAS 登录和教务系统访问成功');
      return;
    }
    throw new Error('教务系统重定向次数超过限制');
  }

  async fetchResource(targetUrl, options = {}) {
    const target = new URL(targetUrl);
    const origin = canonicalOrigin(target);
    const result = await this.webVpnAgent.requestWithSession(
      (client) => client.requestResource(target, {
        method: options.method ?? 'GET',
        headers: options.headers ?? {},
        body: options.body,
        clientCookies: this.cookieEntries(origin),
      }),
      (candidate) => candidate.redirect?.kind === 'webvpn_session_expired',
    );
    const changed = this.captureCookies(origin, result.clientSetCookies);
    if (changed) await this.persist();
    return {
      status: result.response.status,
      contentType: result.response.headers.get('content-type') ?? '',
      headers: Object.fromEntries(result.response.headers.entries()),
      redirect: result.redirect,
      body: Buffer.from(await result.response.arrayBuffer()),
    };
  }

  restoreCookies(cookies) {
    this.cookies.clear();
    for (const cookie of cookies) this.setCookie(cookie.origin, cookie.name, cookie.value);
  }

  cookieEntries(origin) {
    return [...(this.cookies.get(origin) ?? new Map())];
  }

  setCookie(origin, name, value) {
    const canonical = canonicalOrigin(new URL(origin));
    let bucket = this.cookies.get(canonical);
    if (!bucket) {
      bucket = new Map();
      this.cookies.set(canonical, bucket);
    }
    bucket.set(name, value);
  }

  captureCookies(origin, headers) {
    let changed = false;
    for (const header of headers ?? []) {
      const pair = header.split(';', 1)[0];
      const separator = pair.indexOf('=');
      if (separator <= 0) continue;
      const name = pair.slice(0, separator).trim();
      const value = pair.slice(separator + 1).trim();
      let bucket = this.cookies.get(origin);
      if (!bucket) {
        bucket = new Map();
        this.cookies.set(origin, bucket);
      }
      if (value.length === 0 || /(?:^|;)\s*Max-Age=0(?:;|$)/i.test(header)) changed = bucket.delete(name) || changed;
      else if (bucket.get(name) !== value) {
        bucket.set(name, value);
        changed = true;
      }
    }
    return changed;
  }

  async persist() {
    const cookies = [...this.cookies].flatMap(([origin, bucket]) => (
      [...bucket].map(([name, value]) => ({ origin, name, value }))
    ));
    await this.sessionStore.save({ cookies, authenticatedAt: this.authenticatedAt });
  }

  expireChallenge() {
    if (!this.activeChallenge || Date.now() - this.activeChallenge.createdAt <= CHALLENGE_TTL_MS) return;
    this.activeChallenge = null;
    this.setState('idle', 'CAS 验证码已过期，请重新发送');
  }

  setState(phase, message) {
    this.phase = phase;
    this.message = message;
    this.emit('change', this.publicStatus());
  }

  runExclusive(operation) {
    if (this.coordinator) return this.coordinator.exclusive(operation);
    const next = this.operation.then(operation, operation);
    this.operation = next.catch(() => {});
    return next;
  }
}

function casLoginUrl() {
  return `${CAS_ORIGIN}/lyuapServer/login?service=${encodeURIComponent(CAS_SERVICE)}`;
}

function canonicalOrigin(url) {
  const canonical = new URL(url);
  canonical.protocol = 'https:';
  if (!ALLOWED_COOKIE_ORIGINS.has(canonical.origin)) throw new Error('CAS resource origin is not allowed');
  return canonical.origin;
}

function encryptRsa(value) {
  return crypto.publicEncrypt(
    { key: publicKey, padding: crypto.constants.RSA_PKCS1_PADDING },
    Buffer.from(value, 'utf8'),
  ).toString('hex');
}

function bigintBytes(hex) {
  const normalized = hex.replace(/^00+/, '');
  return Buffer.from(normalized.length % 2 === 0 ? normalized : `0${normalized}`, 'hex');
}

function parseJson(body, label) {
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    throw new Error(`${label} returned invalid JSON`);
  }
}

function parseTicketText(body, contentType) {
  const text = body.toString('utf8').trim();
  const value = /application\/json/i.test(contentType)
    ? JSON.parse(text)
    : text;
  if (typeof value !== 'string') return null;
  if (/^(?:NOREGISTER|NOAUTHORIZATION)(?:;|$)/.test(value)) return null;
  return /^[A-Za-z0-9._~-]{8,4096}$/.test(value) ? value : null;
}

function extractSmsCode(message) {
  const matches = String(message).match(/(?<!\d)\d{6}(?!\d)/g) ?? [];
  const candidates = [...new Set(matches)];
  if (candidates.length !== 1) throw new Error('短信中必须包含唯一的六位验证码');
  return candidates[0];
}

function maskPhone(phone) {
  return `${phone.slice(0, 3)}****${phone.slice(-4)}`;
}

function sanitizeUrl(value) {
  const url = new URL(value);
  url.searchParams.delete('ticket');
  url.searchParams.delete('code');
  return url.href;
}

function decodePage(body, contentType) {
  const charset = /charset\s*=\s*["']?([^;"'\s]+)/i.exec(contentType)?.[1]?.toLowerCase();
  const encoding = charset === 'gbk' || charset === 'gb2312' ? 'gb18030' : charset ?? 'utf-8';
  try {
    return new TextDecoder(encoding).decode(body);
  } catch {
    return new TextDecoder('utf-8').decode(body);
  }
}

function pageTitle(html) {
  return /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.replace(/\s+/g, ' ').trim() ?? '';
}

function readAcademicProfileField(html, expectedLabel) {
  const fields = html.matchAll(
    /<div\b[^>]*class=["'][^"']*\bprofile-info-name\b[^"']*["'][^>]*>([\s\S]*?)<\/div>\s*<div\b[^>]*class=["'][^"']*\bprofile-info-value\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/gi,
  );
  for (const field of fields) {
    const label = cleanAcademicText(field[1]).replace(/[：:]$/, '').trim();
    if (label !== expectedLabel) continue;
    return cleanAcademicText(field[2]);
  }
  return '';
}

function cleanAcademicText(value) {
  return String(value)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function isAuthenticatedAcademicHtml(html) {
  return /URP综合教务系统首页|本学期课程表|个人管理|教学资源|选课|成绩|学籍信息/.test(html)
    && !/name=["']password["']|j_spring_security_check/.test(html);
}

function isUnauthenticatedAcademicResponse(response) {
  const location = response.redirect?.location;
  if (location) {
    const target = new URL(location);
    if (target.origin === CAS_ORIGIN || /^\/(?:login|logout|enterOut)(?:\/|$)/.test(target.pathname)) return true;
  }
  if (!/text\/html|application\/xhtml\+xml/i.test(response.contentType)) return false;
  const html = decodePage(response.body, response.contentType);
  return /统一身份认证|name=["'](?:password|j_password)["']|action=["'][^"']*(?:\/sigin|j_spring_security_check)/i.test(html);
}
