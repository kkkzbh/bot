import { encryptPassword, encryptWebVpnHost } from './crypto.mjs';

const DEFAULT_BASE_URL = 'https://v.hbu.cn';
const DEFAULT_RESOURCE_PROBE_URL = 'https://zhjw.hbu.cn/index';

function requireMatch(html, pattern, label) {
  const match = pattern.exec(html);
  if (!match) {
    throw new Error(`HBU login page did not contain ${label}`);
  }
  return match[1];
}

export class HbuClient {
  constructor({
    baseUrl = DEFAULT_BASE_URL,
    fetchImpl = fetch,
    initialCookies = [],
    onCookiesChanged = async () => {},
    allowedResourceOrigins = [
      'https://zhjw.hbu.cn',
      'https://zhjw.hbu.edu.cn',
      'https://cas.hbu.edu.cn',
    ],
  } = {}) {
    if (typeof onCookiesChanged !== 'function') throw new Error('Cookie change handler must be a function');
    this.baseUrl = new URL(baseUrl);
    this.fetchImpl = fetchImpl;
    this.cookies = new Map(initialCookies);
    this.onCookiesChanged = onCookiesChanged;
    this.resourceOrigins = new Set(allowedResourceOrigins.map((value) => new URL(value).origin));
    this.csrf = null;
    this.captchaId = null;
    this.username = null;
    this.phone = null;
    this.userInfo = null;
  }

  cookieHeader() {
    return [...this.cookies.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
  }

  async captureCookies(response, excludedNames = new Set()) {
    let changed = false;
    for (const header of response.headers.getSetCookie()) {
      const first = header.split(';', 1)[0];
      const separator = first.indexOf('=');
      if (separator <= 0) continue;
      const name = first.slice(0, separator).trim();
      const value = first.slice(separator + 1).trim();
      if (excludedNames.has(name)) continue;
      if (value === '') changed = this.cookies.delete(name) || changed;
      else if (this.cookies.get(name) !== value) {
        this.cookies.set(name, value);
        changed = true;
      }
    }
    if (changed) await this.persistCookies();
  }

  async clearCookies() {
    this.csrf = null;
    this.captchaId = null;
    this.username = null;
    this.phone = null;
    this.userInfo = null;
    if (this.cookies.size === 0) return;
    this.cookies.clear();
    await this.persistCookies();
  }

  async persistCookies() {
    await this.onCookiesChanged([...this.cookies.entries()]);
  }

  async request(path, {
    method = 'GET',
    form,
    headers = {},
    clientCookies = [],
    excludeCookieNames = new Set(),
  } = {}) {
    const target = new URL(path, this.baseUrl);
    if (target.origin !== this.baseUrl.origin) throw new Error('HBU request origin is not allowed');
    const requestHeaders = new Headers(headers);
    const combinedCookies = [...this.cookies.entries()];
    const ownedCookieNames = new Set(this.cookies.keys());
    for (const entry of validateClientCookies(clientCookies)) {
      if (ownedCookieNames.has(entry[0])) throw new Error('Client cookie collides with a WebVPN cookie');
      combinedCookies.push(entry);
    }
    if (combinedCookies.length > 0) {
      requestHeaders.set('cookie', combinedCookies.map(([name, value]) => `${name}=${value}`).join('; '));
    }
    requestHeaders.set('user-agent', 'HBU-WebVPN-Agent/0.1');

    let body;
    if (form) {
      body = form instanceof URLSearchParams ? form : new URLSearchParams(form);
      requestHeaders.set('content-type', 'application/x-www-form-urlencoded;charset=UTF-8');
    }

    let response;
    try {
      response = await this.fetchImpl(target, {
        method,
        headers: requestHeaders,
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      const detail = error?.cause?.message ?? error?.message ?? String(error);
      throw new Error(`HBU request failed: ${detail}`);
    }
    await this.captureCookies(response, excludeCookieNames);
    return response;
  }

  async requestResource(target, { method = 'GET', headers = {}, body, clientCookies = [] } = {}) {
    if (!this.userInfo) throw new Error('An authenticated WebVPN session is required');
    const logicalTarget = new URL(target);
    if (!this.resourceOrigins.has(logicalTarget.origin)) {
      throw new Error('Resource target origin is not allowed');
    }
    let resourceUrl = new URL(this.webVpnUrl(logicalTarget));
    const requestHeaders = new Headers(headers);

    for (const name of ['origin', 'referer']) {
      const value = requestHeaders.get(name);
      if (!value) continue;
      const headerUrl = new URL(value);
      if (!this.resourceOrigins.has(headerUrl.origin)) throw new Error(`Resource ${name} origin is not allowed`);
      requestHeaders.set(name, name === 'origin' ? this.baseUrl.origin : this.webVpnUrl(headerUrl));
    }

    let currentMethod = method;
    let currentBody = body;
    const clientSetCookies = [];
    for (let transitionCount = 0; transitionCount <= 8; transitionCount += 1) {
      const result = await this.requestWebVpnUrl(resourceUrl, {
        method: currentMethod,
        headers: transitionCount === 0 ? requestHeaders : {},
        body: currentBody,
        clientCookies: transitionCount === 0 ? clientCookies : [],
      });
      clientSetCookies.push(...result.clientSetCookies);
      const internalRedirect = webVpnInternalRedirect(result.response, resourceUrl, this.baseUrl);
      if (!internalRedirect) {
        return {
          ...result,
          clientSetCookies,
          resourceUrl,
          redirect: classifyResourceRedirect(result.response, resourceUrl, logicalTarget, this),
        };
      }
      if (transitionCount === 8) {
        throw new Error('HBU WebVPN internal transition exceeded the redirect limit');
      }
      if (result.response.status === 303
        || ((result.response.status === 301 || result.response.status === 302) && currentMethod === 'POST')) {
        currentMethod = 'GET';
        currentBody = undefined;
      }
      resourceUrl = internalRedirect;
    }
    throw new Error('Unreachable HBU WebVPN resource transition');
  }

  async requestWebVpnPath(path, options = {}) {
    if (!this.userInfo) throw new Error('An authenticated WebVPN session is required');
    const resourceUrl = new URL(path, this.baseUrl);
    if (resourceUrl.origin !== this.baseUrl.origin) {
      throw new Error('WebVPN path must remain on the configured WebVPN origin');
    }
    const result = await this.requestWebVpnUrl(resourceUrl, options);
    return { ...result, resourceUrl };
  }

  async requestWebVpnUrl(resourceUrl, { method = 'GET', headers = {}, body, clientCookies = [] } = {}) {
    const requestHeaders = new Headers(headers);
    if (requestHeaders.has('cookie')) throw new Error('Resource cookies must use the structured cookie field');
    if (!requestHeaders.has('user-agent')) requestHeaders.set('user-agent', 'HBU-WebVPN-Agent/0.1');

    const ownedCookieNames = new Set(this.cookies.keys());
    const combinedCookies = [...this.cookies.entries()];
    for (const entry of clientCookies) {
      if (!Array.isArray(entry) || entry.length !== 2) throw new Error('Client cookie entry is invalid');
      if (ownedCookieNames.has(entry[0])) throw new Error('Client cookie collides with a WebVPN cookie');
      combinedCookies.push(entry);
    }
    if (combinedCookies.length > 0) {
      requestHeaders.set('cookie', combinedCookies.map(([name, value]) => `${name}=${value}`).join('; '));
    }

    let response;
    try {
      response = await this.fetchImpl(resourceUrl, {
        method,
        headers: requestHeaders,
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(20_000),
      });
    } catch (error) {
      const detail = error?.cause?.message ?? error?.message ?? String(error);
      throw new Error(`HBU resource request failed: ${detail}`);
    }

    const clientSetCookies = [];
    let changed = false;
    for (const header of response.headers.getSetCookie()) {
      const first = header.split(';', 1)[0];
      const separator = first.indexOf('=');
      if (separator <= 0) continue;
      const name = first.slice(0, separator).trim();
      const value = first.slice(separator + 1).trim();
      if (!ownedCookieNames.has(name) && !isWebVpnCookieName(name)) {
        clientSetCookies.push(header);
        continue;
      }
      if (value === '') changed = this.cookies.delete(name) || changed;
      else if (this.cookies.get(name) !== value) {
        this.cookies.set(name, value);
        changed = true;
      }
    }
    if (changed) await this.persistCookies();
    return { response, clientSetCookies };
  }

  async loadLoginPage() {
    const response = await this.request('/login');
    if (response.status !== 200) {
      throw new Error(`HBU login page returned HTTP ${response.status}`);
    }
    const html = await response.text();
    this.csrf = requireMatch(html, /name="_csrf"\s+value="([^"]+)"/, 'a CSRF token');
    this.captchaId = requireMatch(html, /name="captcha_id"\s+value="([^"]+)"/, 'a captcha id');
    return html;
  }

  async login({ username, password, captcha = '', reusePage = false }) {
    this.username = username;
    if (!reusePage || !this.csrf || !this.captchaId) await this.loadLoginPage();
    const response = await this.request('/do-login', {
      method: 'POST',
      form: {
        _csrf: this.csrf,
        auth_type: 'local',
        username,
        password: encryptPassword(password),
        captcha,
        needCaptcha: captcha ? 'true' : 'false',
        remember_cookie: 'on',
      },
    });
    const result = await this.readJson(response, 'login');
    if (result.phone) this.phone = result.phone;
    return result;
  }



  async checkSession() {
    const response = await this.request('/user/info');
    if ([301, 302, 303, 307, 308, 401, 403].includes(response.status)) return false;
    if (response.status !== 200) throw new Error(`HBU session check returned HTTP ${response.status}`);
    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.includes('application/json')) return false;
    const info = await response.json();
    if (!info || typeof info !== 'object' || !info.wrdvpnKey || !info.wrdvpnIV) return false;
    this.userInfo = info;
    return true;
  }

  async checkResourceSession() {
    const result = await this.requestResource(DEFAULT_RESOURCE_PROBE_URL);
    if (result.redirect?.kind === 'webvpn_session_expired') {
      await result.response.body?.cancel();
      return false;
    }
    if (result.redirect?.kind === 'unexpected_external_redirect') {
      await result.response.body?.cancel();
      throw new Error('HBU WebVPN resource probe returned an unexpected redirect');
    }
    if (result.response.status === 401 || result.response.status === 403) {
      await result.response.body?.cancel();
      return false;
    }
    const contentType = result.response.headers.get('content-type') ?? '';
    if (contentType.toLowerCase().includes('text/html')) {
      const html = await result.response.text();
      if (isWebVpnLoginHtml(html)) return false;
    } else {
      await result.response.body?.cancel();
    }
    return true;
  }

  async getCaptchaImage() {
    if (!this.captchaId) await this.loadLoginPage();
    const response = await this.request(`/captcha/${encodeURIComponent(this.captchaId)}.png?reload=${Date.now()}`);
    if (!response.ok) throw new Error(`Captcha image returned HTTP ${response.status}`);
    return {
      contentType: response.headers.get('content-type') ?? 'image/png',
      bytes: Buffer.from(await response.arrayBuffer()),
    };
  }

  async loadSmsSlider() {
    const response = await this.request(`/smscode/image?_=${Date.now()}`);
    const data = await this.readJson(response, 'SMS slider');
    return {
      background: await this.assetAsDataUrl(data.p),
      piece: await this.assetAsDataUrl(data.s),
      top: Number(data.h),
    };
  }

  async verifySmsSlider({ width, elapsedMs, locations }) {
    const form = new URLSearchParams();
    form.set('w', String(Math.round(width)));
    form.set('t', String(Math.max(1, Math.round(elapsedMs))));
    locations.forEach((point, index) => {
      form.set(`locations[${index}][x]`, String(Math.round(point.x)));
      form.set(`locations[${index}][y]`, String(Math.round(point.y)));
    });
    const response = await this.request('/smscode/verify', { method: 'POST', form });
    return this.readJson(response, 'SMS slider verification');
  }

  async sendSms() {
    if (!this.phone) throw new Error('HBU did not return a phone number for SMS verification');
    const response = await this.request('/send-sms/', {
      method: 'POST',
      form: { username: this.phone, auth_type: 'local' },
    });
    return this.readJson(response, 'SMS request');
  }

  async submitSecondFactor(code) {
    const response = await this.request('/do-second-login', {
      method: 'POST',
      form: { username: this.username ?? '', code },
    });
    return this.readJson(response, 'second factor');
  }

  async confirmExistingLogin() {
    const response = await this.request('/do-confirm-login', { method: 'POST', form: {} });
    return this.readJson(response, 'login confirmation');
  }

  webVpnUrl(target) {
    if (!this.userInfo) throw new Error('An authenticated WebVPN session is required');
    const url = new URL(target);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error('Only HTTP and HTTPS targets are supported');
    }
    const protocol = url.protocol.slice(0, -1);
    const host = encryptWebVpnHost(url.hostname, this.userInfo.wrdvpnKey, this.userInfo.wrdvpnIV);
    const port = url.port ? `-${url.port}` : '';
    return new URL(`/${protocol}${port}/${host}${url.pathname}${url.search}${url.hash}`, this.baseUrl).href;
  }

  async assetAsDataUrl(value) {
    if (typeof value !== 'string' || value.length === 0) {
      throw new Error('HBU returned an invalid slider image');
    }
    if (value.startsWith('data:')) return value;
    const response = await this.request(value);
    if (!response.ok) throw new Error(`Slider image returned HTTP ${response.status}`);
    const contentType = response.headers.get('content-type') ?? 'image/png';
    const bytes = Buffer.from(await response.arrayBuffer());
    return `data:${contentType};base64,${bytes.toString('base64')}`;
  }

  async readJson(response, operation) {
    const text = await response.text();
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`HBU ${operation} returned invalid JSON (HTTP ${response.status})`);
    }
  }
}

function classifyResourceRedirect(response, resourceUrl, logicalTarget, client) {
  if (![301, 302, 303, 307, 308].includes(response.status)) return null;
  const value = response.headers.get('location');
  if (!value) return null;

  const absoluteLocation = URL.canParse(value) ? new URL(value) : null;
  const absoluteAcademicOrigin = absoluteLocation
    ? canonicalAcademicOrigin(absoluteLocation, client.resourceOrigins)
    : null;
  if (absoluteLocation
    && absoluteAcademicOrigin
    && !absoluteLocation.username
    && !absoluteLocation.password
    && (absoluteLocation.protocol === 'http:' || absoluteLocation.protocol === 'https:')) {
    return {
      kind: 'logical_academic_redirect',
      location: new URL(
        `${absoluteLocation.pathname}${absoluteLocation.search}${absoluteLocation.hash}`,
        absoluteAcademicOrigin,
      ).href,
    };
  }

  const resourceRoots = resourceTargetRoots(client);
  const transportLocation = new URL(value, resourceUrl);
  const resourceRoot = resourceRoots.find((candidate) => (
    transportLocation.origin === candidate.transportRoot.origin
    && transportLocation.pathname.startsWith(candidate.transportRoot.pathname)
  ));
  if (resourceRoot) {
    const relativePath = transportLocation.pathname.slice(resourceRoot.transportRoot.pathname.length);
    return {
      kind: 'logical_academic_redirect',
      location: new URL(
        `/${relativePath}${transportLocation.search}${transportLocation.hash}`,
        resourceRoot.logicalOrigin,
      ).href,
    };
  }

  const sourceKind = resourceSourceKind(resourceUrl, resourceRoots, client.baseUrl);
  if (!absoluteLocation) {
    if (transportLocation.pathname === '/login') {
      if (sourceKind === 'webvpn_internal' || sourceKind === 'webvpn_management') {
        return { kind: 'webvpn_session_expired' };
      }
      return { kind: 'webvpn_session_expired' };
    }
    if (sourceKind === 'webvpn_management') {
      return {
        kind: 'unexpected_external_redirect',
        originClass: 'webvpn',
        path: transportLocation.pathname,
      };
    }
    return {
      kind: 'logical_academic_redirect',
      location: new URL(value, logicalTarget).href,
    };
  }

  if (absoluteLocation.origin === client.baseUrl.origin && absoluteLocation.pathname === '/login') {
    return { kind: 'webvpn_session_expired' };
  }
  return {
    kind: 'unexpected_external_redirect',
    originClass: absoluteLocation.origin === client.baseUrl.origin ? 'webvpn' : 'external',
    path: absoluteLocation.pathname,
  };
}

function isWebVpnLoginHtml(html) {
  return /<title>\s*WEBVPN资源访问系统\s*<\/title>/i.test(html);
}

function resourceTargetRoots(client) {
  return [...client.resourceOrigins].flatMap((logicalOrigin) => (
    ['https:', 'http:'].map((protocol) => {
      const target = new URL(logicalOrigin);
      target.protocol = protocol;
      target.pathname = '/';
      target.search = '';
      target.hash = '';
      return {
        logicalOrigin,
        transportRoot: new URL(client.webVpnUrl(target)),
      };
    })
  ));
}

function resourceSourceKind(resourceUrl, resourceRoots, baseUrl) {
  if (resourceRoots.some((root) => (
    resourceUrl.origin === root.transportRoot.origin
    && resourceUrl.pathname.startsWith(root.transportRoot.pathname)
  ))) return 'encoded_resource';
  if (resourceUrl.origin === baseUrl.origin && resourceUrl.pathname.startsWith('/wengine-vpn/')) {
    return 'webvpn_internal';
  }
  return 'webvpn_management';
}

function canonicalAcademicOrigin(location, allowedOrigins) {
  if (location.port || (location.protocol !== 'http:' && location.protocol !== 'https:')) return null;
  const target = new URL(location);
  target.protocol = 'https:';
  return allowedOrigins.has(target.origin) ? target.origin : null;
}

function isWebVpnCookieName(name) {
  return /^(?:wengine_|wrdvpn)/i.test(name);
}

function validateClientCookies(value) {
  if (!Array.isArray(value) || value.length > 64) throw new Error('Client cookies are invalid');
  return value.map((entry) => {
    if (!Array.isArray(entry) || entry.length !== 2) throw new Error('Client cookie entry is invalid');
    const [name, cookieValue] = entry;
    if (typeof name !== 'string' || !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) {
      throw new Error('Client cookie name is invalid');
    }
    if (typeof cookieValue !== 'string' || cookieValue.length > 4096 || /[\0\r\n;]/.test(cookieValue)) {
      throw new Error('Client cookie value is invalid');
    }
    return [name, cookieValue];
  });
}

function webVpnInternalRedirect(response, resourceUrl, baseUrl) {
  if (![301, 302, 303, 307, 308].includes(response.status)) return null;
  const location = response.headers.get('location');
  if (!location) return null;
  const target = new URL(location, resourceUrl);
  return target.origin === baseUrl.origin && target.pathname.startsWith('/wengine-vpn/') ? target : null;
}
