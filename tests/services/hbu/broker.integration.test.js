import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'vitest';
import { WebVpnAgent, WebVpnSessionUnavailableError } from '../../../services/hbu/agent.mjs';
import { createBrokerServer as createActualBrokerServer } from '../../../services/hbu/broker.mjs';
import { HbuClient } from '../../../services/hbu/hbu-client.mjs';

test('resource requests isolate WebVPN cookies from client cookies', async () => {
  const setCookieHeaders = new Headers();
  setCookieHeaders.append('set-cookie', 'wengine_session=new-agent-value; Path=/; HttpOnly');
  setCookieHeaders.append('set-cookie', 'JSESSIONID=new-client-value; Path=/; HttpOnly');
  let capturedCookie = '';
  const snapshots = [];
  const client = new HbuClient({
    initialCookies: [['wengine_session', 'old-agent-value']],
    onCookiesChanged: async (cookies) => snapshots.push(cookies),
    fetchImpl: async (_url, init) => {
      capturedCookie = new Headers(init.headers).get('cookie') ?? '';
      return new Response('ok', { status: 200, headers: setCookieHeaders });
    },
  });
  client.userInfo = { wrdvpnKey: 'wrdvpnisthebest!', wrdvpnIV: 'wrdvpnisthebest!' };

  const result = await client.requestResource('https://zhjw.hbu.cn/login', {
    clientCookies: [['JSESSIONID', 'old-client-value']],
  });
  assert.match(capturedCookie, /wengine_session=old-agent-value/);
  assert.match(capturedCookie, /JSESSIONID=old-client-value/);
  assert.deepEqual(result.clientSetCookies, ['JSESSIONID=new-client-value; Path=/; HttpOnly']);
  assert.deepEqual(snapshots.at(-1), [['wengine_session', 'new-agent-value']]);
});

test('resource requests complete the WebVPN internal transition without replacing the shared session', async () => {
  const requests = [];
  const snapshots = [];
  let client;
  client = new HbuClient({
    baseUrl: 'https://v.hbu.cn',
    initialCookies: [['wengine_session', 'shared-session']],
    onCookiesChanged: async (cookies) => snapshots.push(cookies),
    fetchImpl: async (url, init) => {
      const target = new URL(url);
      requests.push({
        pathname: target.pathname,
        cookie: new Headers(init.headers).get('cookie') ?? '',
      });
      if (requests.length === 1) {
        const headers = new Headers({ location: '/wengine-vpn/resource/connect' });
        headers.append('set-cookie', 'wengine_route=route-a; Path=/; HttpOnly');
        headers.append('set-cookie', 'JSESSIONID=rotated-academic; Path=/; HttpOnly');
        return new Response('', {
          status: 302,
          headers,
        });
      }
      return new Response('', {
        status: 302,
        headers: { location: new URL(client.webVpnUrl('https://zhjw.hbu.cn/login')).pathname },
      });
    },
  });
  client.userInfo = { wrdvpnKey: 'wrdvpnisthebest!', wrdvpnIV: 'wrdvpnisthebest!' };

  const result = await client.requestResource('https://zhjw.hbu.cn/login', {
    clientCookies: [['JSESSIONID', 'academic-session']],
  });

  assert.equal(requests.length, 2);
  assert.match(requests[0].cookie, /wengine_session=shared-session/);
  assert.match(requests[0].cookie, /JSESSIONID=academic-session/);
  assert.equal(requests[1].pathname, '/wengine-vpn/resource/connect');
  assert.match(requests[1].cookie, /wengine_session=shared-session/);
  assert.match(requests[1].cookie, /wengine_route=route-a/);
  assert.doesNotMatch(requests[1].cookie, /JSESSIONID=/);
  assert.equal(result.response.status, 302);
  assert.equal(
    result.response.headers.get('location'),
    new URL(client.webVpnUrl('https://zhjw.hbu.cn/login')).pathname,
  );
  assert.deepEqual(result.redirect, {
    kind: 'logical_academic_redirect',
    location: 'https://zhjw.hbu.cn/login',
  });
  assert.deepEqual(result.clientSetCookies, ['JSESSIONID=rotated-academic; Path=/; HttpOnly']);
  assert.equal(snapshots.some((cookies) => cookies.some(([name]) => name === 'wengine_route')), true);
  assert.equal(snapshots.some((cookies) => cookies.some(([name]) => name === 'JSESSIONID')), false);
});

test('resource requests resolve relative academic redirects against the logical URL', async () => {
  const client = new HbuClient({
    baseUrl: 'https://v.hbu.cn',
    initialCookies: [['wengine_session', 'shared-session']],
    fetchImpl: async () => new Response('', {
      status: 302,
      headers: { location: '/enterOut?from=logout' },
    }),
  });
  client.userInfo = { wrdvpnKey: 'wrdvpnisthebest!', wrdvpnIV: 'wrdvpnisthebest!' };

  const result = await client.requestResource('https://zhjw.hbu.cn/logout');

  assert.deepEqual(result.redirect, {
    kind: 'logical_academic_redirect',
    location: 'https://zhjw.hbu.cn/enterOut?from=logout',
  });
});

test('resource requests preserve WebVPN provenance for a relative login redirect', async () => {
  const client = new HbuClient({
    baseUrl: 'https://v.hbu.cn',
    initialCookies: [['wengine_session', 'shared-session']],
    fetchImpl: async (url) => {
      const target = new URL(url);
      if (!target.pathname.startsWith('/wengine-vpn/')) {
        return new Response('', { status: 302, headers: { location: '/wengine-vpn/resource/connect' } });
      }
      return new Response('', { status: 302, headers: { location: '/login' } });
    },
  });
  client.userInfo = { wrdvpnKey: 'wrdvpnisthebest!', wrdvpnIV: 'wrdvpnisthebest!' };

  const result = await client.requestResource('https://zhjw.hbu.cn/logout');

  assert.deepEqual(result.redirect, { kind: 'webvpn_session_expired' });
});

test('encoded resource login redirects fail without a management health probe', async () => {
  const requests = [];
  const snapshots = [];
  const client = new HbuClient({
    baseUrl: 'https://v.hbu.cn',
    initialCookies: [['wengine_session', 'shared-session']],
    onCookiesChanged: async (cookies) => snapshots.push(cookies),
    fetchImpl: async (url) => {
      requests.push(new URL(url).pathname);
      return new Response('', { status: 302, headers: { location: '/login' } });
    },
  });
  client.userInfo = { wrdvpnKey: 'wrdvpnisthebest!', wrdvpnIV: 'wrdvpnisthebest!' };

  const result = await client.requestResource('https://zhjw.hbu.cn/student/index');

  assert.deepEqual(result.redirect, { kind: 'webvpn_session_expired' });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].endsWith('/student/index'), true);
  assert.deepEqual(snapshots, []);
});

test('resource requests return academic cookie deletion to the requesting client', async () => {
  const headers = new Headers();
  headers.append('set-cookie', 'JSESSIONID=; Path=/; Max-Age=0');
  const client = new HbuClient({
    initialCookies: [['wengine_session', 'shared-session']],
    fetchImpl: async () => new Response('ok', { status: 200, headers }),
  });
  client.userInfo = { wrdvpnKey: 'wrdvpnisthebest!', wrdvpnIV: 'wrdvpnisthebest!' };

  const result = await client.requestResource('https://zhjw.hbu.cn/logout', {
    clientCookies: [['JSESSIONID', 'academic-session']],
  });

  assert.deepEqual(result.clientSetCookies, ['JSESSIONID=; Path=/; Max-Age=0']);
  assert.equal(client.cookies.has('JSESSIONID'), false);
});

test('resource session probe accepts the HBU unified-auth redirect', async () => {
  let client;
  client = new HbuClient({
    initialCookies: [['wengine_session', 'shared-session']],
    fetchImpl: async () => new Response('', {
      status: 302,
      headers: {
        location: client.webVpnUrl('https://cas.hbu.edu.cn/lyuapServer/login?service=academic'),
      },
    }),
  });
  client.userInfo = { wrdvpnKey: 'wrdvpnisthebest!', wrdvpnIV: 'wrdvpnisthebest!' };

  assert.equal(await client.checkResourceSession(), true);
});

test('resource requests classify a direct CAS login redirect as an allowed resource redirect', async () => {
  const client = new HbuClient({
    initialCookies: [['wengine_session', 'shared-session']],
    fetchImpl: async () => new Response('', {
      status: 302,
      headers: { location: 'https://cas.hbu.edu.cn/lyuapServer/login?service=https%3A%2F%2Fv.hbu.cn%2Flogin' },
    }),
  });
  client.userInfo = { wrdvpnKey: 'wrdvpnisthebest!', wrdvpnIV: 'wrdvpnisthebest!' };

  const result = await client.requestResource('https://zhjw.hbu.cn/');

  assert.deepEqual(result.redirect, {
    kind: 'logical_academic_redirect',
    location: 'https://cas.hbu.edu.cn/lyuapServer/login?service=https%3A%2F%2Fv.hbu.cn%2Flogin',
  });
});

test('resource session probe accepts a 200 CAS login shell as valid resource transport', async () => {
  const client = new HbuClient({
    initialCookies: [['wengine_session', 'shared-session']],
    fetchImpl: async () => new Response(
      '<!doctype html><html><head><title>统一身份认证平台</title></head><body><div id="root"></div></body></html>',
      { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
    ),
  });
  client.userInfo = { wrdvpnKey: 'wrdvpnisthebest!', wrdvpnIV: 'wrdvpnisthebest!' };

  assert.equal(await client.checkResourceSession(), true);
});

test('resource session probe treats a 200 WebVPN login portal as session expiry', async () => {
  const requests = [];
  const client = new HbuClient({
    initialCookies: [['wengine_session', 'shared-session']],
    fetchImpl: async (url) => {
      requests.push(new URL(url).pathname);
      return new Response(
        '<!doctype html><html><head><title>WEBVPN资源访问系统</title></head><body></body></html>',
        { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
      );
    },
  });
  client.userInfo = { wrdvpnKey: 'wrdvpnisthebest!', wrdvpnIV: 'wrdvpnisthebest!' };

  assert.equal(await client.checkResourceSession(), false);
  assert.equal(requests.length, 1);
  assert.match(requests[0], /\/index$/);
});

test('resource requests reject targets outside the explicit HBU boundary', async () => {
  const client = new HbuClient();
  client.userInfo = { wrdvpnKey: 'wrdvpnisthebest!', wrdvpnIV: 'wrdvpnisthebest!' };
  await assert.rejects(() => client.requestResource('https://example.com/'), /target origin is not allowed/);
});

test('broker routes requests through the selected WebVPN session', async (t) => {
  const token = randomBytes(32);
  const capturedRequests = [];
  const client = {
    baseUrl: new URL('https://v.hbu.cn'),
    webVpnUrl(target) {
      const url = new URL(target);
      return `https://v.hbu.cn/${url.protocol.slice(0, -1)}/encoded-host${url.pathname}${url.search}`;
    },
    async requestResource(target, options) {
      assert.equal(new URL(target).origin, 'https://zhjw.hbu.cn');
      assert.equal(options.method, 'POST');
      capturedRequests.push({
        body: Buffer.from(options.body).toString(),
        clientCookies: options.clientCookies,
      });
      return {
        response: new Response('', {
          status: 302,
          headers: { location: '/http/encoded-host/index?from=login' },
        }),
        clientSetCookies: ['JSESSIONID=value; Path=/'],
        resourceUrl: new URL('https://v.hbu.cn/https/encoded-host/login'),
        redirect: {
          kind: 'logical_academic_redirect',
          location: 'https://zhjw.hbu.cn/index?from=login',
        },
      };
    },
  };
  const server = createBrokerServer({
    agent: sessionAgent(client),
    token,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.onTestFinished(() => server.close());
  const address = server.address();
  const url = `http://127.0.0.1:${address.port}/v1/fetch`;

  const unauthorized = await fetch(url, { method: 'POST', body: '{}' });
  assert.equal(unauthorized.status, 401);

  const forbidden = await brokerFetch(url, token, {
    targetUrl: 'https://example.com/',
    cookies: [],
  });
  assert.equal(forbidden.status, 403);

  const first = await brokerFetch(url, token, {
    targetUrl: 'https://zhjw.hbu.cn/login',
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    cookies: [{ name: 'JSESSIONID', value: 'client-a' }],
    bodyBase64: Buffer.from('username=student-a').toString('base64'),
  });
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), {
    ok: true,
    status: 302,
    url: 'https://zhjw.hbu.cn/login',
    headers: {
      'content-type': 'text/plain;charset=UTF-8',
      location: 'https://zhjw.hbu.cn/index?from=login',
    },
    setCookies: ['JSESSIONID=value; Path=/'],
    bodyBase64: '',
  });

  const second = await brokerFetch(url, token, {
    targetUrl: 'https://zhjw.hbu.cn/login',
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    cookies: [{ name: 'JSESSIONID', value: 'client-b' }],
    bodyBase64: Buffer.from('username=student-b').toString('base64'),
  });
  assert.equal(second.status, 200);
  assert.deepEqual(capturedRequests, [
    { body: 'username=student-a', clientCookies: [['JSESSIONID', 'client-a']] },
    { body: 'username=student-b', clientCookies: [['JSESSIONID', 'client-b']] },
  ]);
});

test('CAS broker keeps academic cookies inside the CAS session owner', async (t) => {
  const token = randomBytes(32);
  const captured = [];
  const academicAgent = {
    expectedStudentId: '20231202051',
    async requestAcademicResource(target, options) {
      captured.push({ target: target.href, options });
      return {
        status: 200,
        headers: { 'content-type': 'application/json; charset=utf-8' },
        redirect: null,
        body: Buffer.from('{"ok":true}'),
      };
    },
  };
  const server = createBrokerServer({
    agent: sessionAgent({}),
    academicAgent,
    token,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.onTestFinished(() => server.close());
  const address = server.address();
  const url = `http://127.0.0.1:${address.port}/v1/cas/fetch`;

  const rejectedCookies = await brokerFetch(url, token, {
    targetUrl: 'https://zhjw.hbu.cn/student/rollManagement/rollInfo/index',
    cookies: [{ name: 'JSESSIONID', value: 'caller-controlled' }],
  });
  assert.equal(rejectedCookies.status, 400);
  assert.equal((await rejectedCookies.json()).code, 'cas_cookies_forbidden');
  assert.equal(captured.length, 0);

  const response = await brokerFetch(url, token, {
    targetUrl: 'https://zhjw.hbu.cn/student/rollManagement/rollInfo/index',
    method: 'GET',
    headers: { accept: 'application/json' },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    status: 200,
    url: 'https://zhjw.hbu.cn/student/rollManagement/rollInfo/index',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    setCookies: [],
    bodyBase64: Buffer.from('{"ok":true}').toString('base64'),
  });
  assert.equal(captured.length, 1);
  assert.equal(Object.hasOwn(captured[0].options, 'clientCookies'), false);
});

test('broker exposes the configured local CAS captcha solver', async (t) => {
  const token = randomBytes(32);
  const solved = [];
  const server = createBrokerServer({
    agent: sessionAgent({}),
    academicAgent: {
      async solveCaptcha(content) {
        solved.push(content);
        return { expression: '2+7', answer: 9, confidence: 1, latencyMs: 4 };
      },
    },
    token,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.onTestFinished(() => server.close());
  const address = server.address();

  const response = await brokerFetch(`http://127.0.0.1:${address.port}/v1/captcha/solve`, token, {
    content: 'data:image/png;base64,AA==',
  });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    result: { expression: '2+7', answer: 9, confidence: 1, latencyMs: 4 },
  });
  assert.deepEqual(solved, ['data:image/png;base64,AA==']);
});

test('broker preserves the active verification challenge', async (t) => {
  const token = randomBytes(32);
  const agent = new WebVpnAgent({
    client: {},
    notifier: { subscriptions: [], async notify() {} },
    credentials: { username: 'student', password: 'secret' },
  });
  agent.setChallenge('sms', '需要短信双重验证');
  const server = createBrokerServer({ agent, token });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.onTestFinished(() => server.close());
  const address = server.address();

  const response = await brokerFetch(`http://127.0.0.1:${address.port}/v1/fetch`, token, {
    targetUrl: 'https://zhjw.hbu.cn/login',
    cookies: [],
  });

  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    ok: false,
    code: 'webvpn_interaction_required',
    message: '需要短信双重验证',
    challenge: 'sms',
  });
});

test('broker surfaces typed resource expiry from the session owner', async (t) => {
  const token = randomBytes(32);
  let requests = 0;
  const client = {
    baseUrl: new URL('https://v.hbu.cn'),
    webVpnUrl(target) {
      const url = new URL(target);
      return `https://v.hbu.cn/${url.protocol.slice(0, -1)}/encoded-host${url.pathname}${url.search}`;
    },
    async requestResource() {
      requests += 1;
      return {
        response: new Response('', { status: 302, headers: { location: '/login' } }),
        clientSetCookies: [],
        resourceUrl: new URL('https://v.hbu.cn/https/encoded-host/score'),
        redirect: { kind: 'webvpn_session_expired' },
      };
    },
  };
  const agent = sessionAgent(client);
  const server = createBrokerServer({ agent, token });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.onTestFinished(() => server.close());
  const address = server.address();

  const response = await brokerFetch(`http://127.0.0.1:${address.port}/v1/fetch`, token, {
    targetUrl: 'https://zhjw.hbu.cn/score',
    cookies: [],
  });
  const body = await response.json();
  assert.equal(response.status, 503);
  assert.equal(body.code, 'webvpn_session_expired');
  assert.equal(body.message, 'HBU WebVPN resource session expired');
  assert.equal(requests, 1);
  assert.equal(agent.refreshes, 0);
});

test('broker canonicalizes a direct HTTP academic redirect without refreshing WebVPN', async (t) => {
  const token = randomBytes(32);
  const client = {
    baseUrl: new URL('https://v.hbu.cn'),
    webVpnUrl(target) {
      const url = new URL(target);
      return `https://v.hbu.cn/${url.protocol.slice(0, -1)}/encoded-host${url.pathname}${url.search}`;
    },
    async requestResource() {
      return {
        response: new Response('', {
          status: 302,
          headers: { location: 'http://zhjw.hbu.cn/student/login' },
        }),
        clientSetCookies: [],
        resourceUrl: new URL('https://v.hbu.cn/https/encoded-host/score'),
        redirect: {
          kind: 'logical_academic_redirect',
          location: 'https://zhjw.hbu.cn/student/login',
        },
      };
    },
  };
  const agent = sessionAgent(client);
  const server = createBrokerServer({ agent, token });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.onTestFinished(() => server.close());
  const address = server.address();

  const response = await brokerFetch(`http://127.0.0.1:${address.port}/v1/fetch`, token, {
    targetUrl: 'https://zhjw.hbu.cn/score',
    cookies: [],
  });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.status, 302);
  assert.equal(body.headers.location, 'https://zhjw.hbu.cn/student/login');
  assert.equal(agent.refreshes, 0);
});

test('broker forwards an allowed CAS redirect without refreshing WebVPN', async (t) => {
  const token = randomBytes(32);
  const client = {
    baseUrl: new URL('https://v.hbu.cn'),
    webVpnUrl(target) {
      const url = new URL(target);
      return `https://v.hbu.cn/${url.protocol.slice(0, -1)}/encoded-host${url.pathname}${url.search}`;
    },
    async requestResource() {
      return {
        response: new Response('', {
          status: 302,
          headers: { location: 'https://cas.hbu.edu.cn/lyuapServer/login?service=academic' },
        }),
        clientSetCookies: [],
        resourceUrl: new URL('https://v.hbu.cn/https/encoded-host/index'),
        redirect: {
          kind: 'logical_academic_redirect',
          location: 'https://cas.hbu.edu.cn/lyuapServer/login?service=academic',
        },
      };
    },
  };
  const agent = sessionAgent(client);
  const server = createBrokerServer({ agent, token });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.onTestFinished(() => server.close());
  const address = server.address();

  const response = await brokerFetch(`http://127.0.0.1:${address.port}/v1/fetch`, token, {
    targetUrl: 'https://zhjw.hbu.cn/index',
    cookies: [],
  });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.status, 302);
  assert.equal(body.headers.location, 'https://cas.hbu.edu.cn/lyuapServer/login?service=academic');
  assert.equal(agent.refreshes, 0);
});

test('connected agent completes WebVPN bootstrap and academic HTTP redirect without relogin', async (t) => {
  const token = randomBytes(32);
  const requests = [];
  const client = new HbuClient({
    baseUrl: 'https://v.hbu.cn',
    initialCookies: [['wengine_session', 'verified-session']],
    fetchImpl: async (url, init) => {
      const target = new URL(url);
      requests.push({ pathname: target.pathname, cookie: new Headers(init.headers).get('cookie') ?? '' });
      if (target.pathname.endsWith('/score')) {
        return new Response('', {
          status: 302,
          headers: {
            location: '/wengine-vpn/resource/connect',
            'set-cookie': 'wengine_route=route-a; Path=/; HttpOnly',
          },
        });
      }
      if (target.pathname === '/wengine-vpn/resource/connect') {
        return new Response('', {
          status: 302,
          headers: { location: client.webVpnUrl('http://zhjw.hbu.edu.cn/student/login') },
        });
      }
      if (target.pathname.endsWith('/student/login')) {
        return new Response('academic login page', { status: 200 });
      }
      throw new Error(`Unexpected test path: ${target.pathname}`);
    },
  });
  client.userInfo = { wrdvpnKey: 'wrdvpnisthebest!', wrdvpnIV: 'wrdvpnisthebest!' };
  let clears = 0;
  let logins = 0;
  client.clearCookies = async () => { clears += 1; };
  client.login = async () => { logins += 1; return { success: false, error: 'NEED_TWO_STEP' }; };
  const agent = new WebVpnAgent({
    client,
    notifier: { subscriptions: [], async notify() {} },
    credentials: { username: 'student', password: 'secret' },
  });
  agent.setConnected();
  const server = createBrokerServer({ agent, token });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.onTestFinished(() => server.close());
  const address = server.address();
  const brokerUrl = `http://127.0.0.1:${address.port}/v1/fetch`;

  const redirectResponse = await brokerFetch(brokerUrl, token, {
    targetUrl: 'https://zhjw.hbu.cn/score',
    cookies: [],
  });
  const redirectPayload = await redirectResponse.json();
  assert.equal(redirectResponse.status, 200);
  assert.equal(redirectPayload.status, 302);
  assert.equal(redirectPayload.headers.location, 'https://zhjw.hbu.edu.cn/student/login');

  const pageResponse = await brokerFetch(brokerUrl, token, {
    targetUrl: redirectPayload.headers.location,
    cookies: [],
  });
  const pagePayload = await pageResponse.json();
  assert.equal(pageResponse.status, 200);
  assert.equal(pagePayload.status, 200);
  assert.equal(Buffer.from(pagePayload.bodyBase64, 'base64').toString(), 'academic login page');
  assert.equal(agent.publicStatus().phase, 'connected');
  assert.equal(clears, 0);
  assert.equal(logins, 0);
  assert.equal(requests.some((request) => request.pathname === '/wengine-vpn/resource/connect'), true);
  assert.equal(requests.some((request) => /wengine_route=route-a/.test(request.cookie)), true);
});

test('broker reports an unknown redirect without refreshing WebVPN', async (t) => {
  const token = randomBytes(32);
  const client = {
    baseUrl: new URL('https://v.hbu.cn'),
    webVpnUrl(target) {
      const url = new URL(target);
      return `https://v.hbu.cn/${url.protocol.slice(0, -1)}/encoded-host${url.pathname}${url.search}`;
    },
    async requestResource() {
      return {
        response: new Response('', {
          status: 302,
          headers: { location: 'https://unexpected.example/login' },
        }),
        clientSetCookies: [],
        resourceUrl: new URL('https://v.hbu.cn/https/encoded-host/score'),
        redirect: {
          kind: 'unexpected_external_redirect',
          originClass: 'external',
          path: '/login',
        },
      };
    },
  };
  const agent = sessionAgent(client);
  const server = createBrokerServer({ agent, token });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.onTestFinished(() => server.close());
  const address = server.address();

  const response = await brokerFetch(`http://127.0.0.1:${address.port}/v1/fetch`, token, {
    targetUrl: 'https://zhjw.hbu.cn/score',
    cookies: [],
  });
  const body = await response.json();

  assert.equal(response.status, 502);
  assert.equal(body.code, 'unexpected_resource_redirect');
  assert.equal(agent.refreshes, 0);
});

function sessionAgent(client) {
  return {
    phase: 'connected',
    client,
    refreshes: 0,
    async requestWithSession(request, isSessionExpired) {
      const result = await request(client);
      if (isSessionExpired(result)) {
        throw new WebVpnSessionUnavailableError(
          'HBU WebVPN resource session expired',
          'webvpn_session_expired',
        );
      }
      return result;
    },
  };
}

function brokerFetch(url, token, body) {
  return fetch(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token.toString('base64url')}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      webVpnSessionKey: url.endsWith('/v1/cas/fetch') ? '20231202051' : '20251202045',
      ...body,
    }),
  });
}

function createBrokerServer(options) {
 return createActualBrokerServer({...options, coordinator: {
   requireLease:()=>({studentId:'20251202045'}),
   execute:(_id,operation)=>operation(),
 }});
}
