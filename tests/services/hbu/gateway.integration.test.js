import assert from 'node:assert/strict';
import { test } from 'vitest';
import { WebVpnSessionUnavailableError } from '../../../services/hbu/agent.mjs';
import { CasAcademicUnavailableError } from '../../../services/hbu/cas-agent.mjs';
import { createGatewayServer } from '../../../services/hbu/gateway.mjs';

const PUBLIC_ORIGIN = 'https://km6.example.ts.net:8443';
const TARGET_ROOT = '/https/encoded-host/';
const HTTP_TARGET_ROOT = '/http/encoded-host/';
const CAS_TARGET_ROOT = '/https/cas-encoded-host/';
const HTTP_CAS_TARGET_ROOT = '/http/cas-encoded-host/';

test('gateway prepares the server CAS session before opening the academic system', async (t) => {
  const { server, url } = await startGateway(t);
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), TARGET_ROOT);
  server.close();
});

test('gateway applies the prepared target session before redirecting the browser', async (t) => {
  const { url } = await startGateway(t, {}, 'connected', false, {}, {
    async prepareBrowserSession() {
      return {
        target: 'https://zhjw.hbu.cn/home',
        cookies: ['JSESSIONID=prepared; Path=/; Secure; HttpOnly'],
      };
    },
  });
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), `${TARGET_ROOT}home`);
  assert.equal(response.headers.get('set-cookie'), 'JSESSIONID=prepared; Path=/; Secure; HttpOnly');
});

test('gateway root HEAD check does not prepare the CAS browser session', async (t) => {
  let preparations = 0;
  const { url } = await startGateway(t, {}, 'connected', false, {}, {
    async prepareBrowserSession() {
      preparations += 1;
    },
  });
  const response = await fetch(url, { method: 'HEAD' });
  assert.equal(response.status, 204);
  assert.equal(preparations, 0);
});

test('gateway can expose a manual-login resource without preparing the academic CAS session', async (t) => {
  const target = 'https://xsfwpt.hbu.cn/HbuXG/Sys/MyUserLogin.aspx';
  const client = {
    baseUrl: new URL('https://v.hbu.cn'),
    webVpnUrl(value) {
      const url = new URL(value);
      return `https://v.hbu.cn/https/student-affairs-host${url.pathname}${url.search}`;
    },
  };
  const agent = {
    phase: 'connected',
    client,
  };
  const server = createGatewayServer({
    agent,
    publicOrigin: 'https://km6.example.ts.net:8444',
    target,
    allowedTargets: ['https://xsfwpt.hbu.cn'],
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.onTestFinished(() => server.close());
  const address = server.address();

  const response = await fetch(`http://127.0.0.1:${address.port}/`, { redirect: 'manual' });

  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), '/https/student-affairs-host/HbuXG/Sys/MyUserLogin.aspx');
});

test('gateway sends an unavailable CAS session to automatic SMS recovery', async (t) => {
  const { url } = await startGateway(t, {}, 'connected', false, {}, {
    async prepareBrowserSession() {
      throw new CasAcademicUnavailableError('等待 CAS 短信自动回传');
    },
  });
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 303);
  assert.equal(
    response.headers.get('location'),
    'https://km6.example.ts.net/?academicReturn=https%3A%2F%2Fkm6.example.ts.net%3A8443%2F',
  );
});

test('gateway forwards browser state while keeping the target boundary', async (t) => {
  let captured;
  const { url } = await startGateway(t, {
    async requestWebVpnPath(path, options) {
      captured = { path, options };
      const headers = new Headers({
        'content-type': 'text/html; charset=utf-8',
        location: 'https://zhjw.hbu.cn/home',
      });
      return {
        response: new Response('<script>const vpn = "https://v.hbu.cn"</script>', {
          status: 302,
          headers,
        }),
        clientSetCookies: ['JSESSIONID=target-value; Domain=zhjw.hbu.cn; Path=/; HttpOnly'],
        resourceUrl: new URL(`https://v.hbu.cn${TARGET_ROOT}login`),
      };
    },
  });
  const response = await fetch(`${url}${TARGET_ROOT.slice(1)}login`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      cookie: 'JSESSIONID=browser-value',
      'content-type': 'application/x-www-form-urlencoded',
      origin: PUBLIC_ORIGIN,
      referer: `${PUBLIC_ORIGIN}${TARGET_ROOT}login`,
    },
    body: 'username=student',
  });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), `${TARGET_ROOT}home`);
  assert.equal(response.headers.get('set-cookie'), 'JSESSIONID=target-value; Path=/; HttpOnly');
  assert.equal(await response.text(), `<script>const vpn = "${PUBLIC_ORIGIN}"</script>`);
  assert.equal(captured.path, `${TARGET_ROOT}login`);
  assert.equal(Buffer.from(captured.options.body).toString(), 'username=student');
  assert.deepEqual(captured.options.clientCookies, [['JSESSIONID', 'browser-value']]);
  assert.equal(captured.options.headers.origin, 'https://v.hbu.cn');
  assert.equal(captured.options.headers.referer, `https://v.hbu.cn${TARGET_ROOT}login`);
});

test('gateway refuses paths outside the academic system', async (t) => {
  const { url } = await startGateway(t);
  const response = await fetch(`${url}https/another-host/secret`);
  assert.equal(response.status, 404);
  assert.equal(await response.text(), 'Gateway path is outside the academic system');
});

test('gateway redirects an obsolete encoded bookmark to its stable root', async (t) => {
  const { url } = await startGateway(t);
  const response = await fetch(`${url}http/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/score`, { redirect: 'manual' });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), '/');
});

test('gateway permits WEngine redirects to the same academic host over HTTP', async (t) => {
  const { url } = await startGateway(t, {
    async requestWebVpnPath(path) {
      return {
        response: new Response('', { status: 302, headers: { location: `${HTTP_TARGET_ROOT}gotoLogin` } }),
        clientSetCookies: [],
        resourceUrl: new URL(path, 'https://v.hbu.cn'),
      };
    },
  });
  const response = await fetch(`${url}${TARGET_ROOT.slice(1)}`, { redirect: 'manual' });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), `${HTTP_TARGET_ROOT}gotoLogin`);
});

test('gateway follows the explicit HBU unified-auth resource boundary', async (t) => {
  const paths = [];
  const { url } = await startGateway(t, {
    async requestWebVpnPath(path) {
      paths.push(path);
      if (path.startsWith(TARGET_ROOT)) {
        return {
          response: new Response('', {
            status: 302,
            headers: { location: `${CAS_TARGET_ROOT}lyuapServer/login?service=academic` },
          }),
          clientSetCookies: [],
          resourceUrl: new URL(path, 'https://v.hbu.cn'),
        };
      }
      return {
        response: new Response('unified auth', { status: 200 }),
        clientSetCookies: [],
        resourceUrl: new URL(path, 'https://v.hbu.cn'),
      };
    },
  });
  const redirect = await fetch(`${url}${TARGET_ROOT.slice(1)}`, { redirect: 'manual' });
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get('location'), `${CAS_TARGET_ROOT}lyuapServer/login?service=academic`);

  const page = await fetch(new URL(redirect.headers.get('location'), url));
  assert.equal(page.status, 200);
  assert.equal(await page.text(), 'unified auth');
  assert.deepEqual(paths, [TARGET_ROOT, `${CAS_TARGET_ROOT}lyuapServer/login?service=academic`]);
});

test('gateway rewrites the WebVPN origin without changing non-UTF-8 bytes', async (t) => {
  const source = Buffer.concat([
    Buffer.from([0x81]),
    Buffer.from('https://v.hbu.cn'),
    Buffer.from([0x82]),
  ]);
  const { url } = await startGateway(t, {
    async requestWebVpnPath(path) {
      return {
        response: new Response(source, { status: 200, headers: { 'content-type': 'text/html; charset=gbk' } }),
        clientSetCookies: [],
        resourceUrl: new URL(path, 'https://v.hbu.cn'),
      };
    },
  });
  const response = await fetch(`${url}${TARGET_ROOT.slice(1)}`);
  const expected = Buffer.concat([
    Buffer.from([0x81]),
    Buffer.from(PUBLIC_ORIGIN),
    Buffer.from([0x82]),
  ]);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), expected);
});

test('gateway fails directly while the WebVPN session is disconnected', async (t) => {
  const { url } = await startGateway(t, {}, 'sms_code');
  const response = await fetch(url);
  assert.equal(response.status, 503);
  assert.equal(await response.text(), 'HBU WebVPN session is not connected');
});

test('gateway sends a top-level challenge request to verification and returns afterward', async (t) => {
  const { url } = await startGateway(t, {}, 'challenge', false, {
    sessionUnavailableError() {
      return new WebVpnSessionUnavailableError(
        '需要短信双重验证',
        'webvpn_interaction_required',
        { challenge: 'sms' },
      );
    },
  });
  const response = await fetch(url, {
    redirect: 'manual',
    headers: { 'sec-fetch-dest': 'document' },
  });
  assert.equal(response.status, 303);
  assert.equal(
    response.headers.get('location'),
    'https://km6.example.ts.net/?return=https%3A%2F%2Fkm6.example.ts.net%3A8443%2F',
  );
});

test('gateway retries a browser request after the shared WebVPN session is refreshed', async (t) => {
  let requests = 0;
  const { url, agent } = await startGateway(t, {
    async requestWebVpnPath(path) {
      requests += 1;
      return {
        response: requests === 1
          ? new Response('', { status: 302, headers: { location: '/login' } })
          : new Response('academic page', { status: 200 }),
        clientSetCookies: [],
        resourceUrl: new URL(path, 'https://v.hbu.cn'),
      };
    },
  }, 'connected', true);
  const response = await fetch(`${url}${TARGET_ROOT.slice(1)}score`);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'academic page');
  assert.equal(requests, 2);
  assert.equal(agent.refreshes, 1);
});

async function startGateway(
  t,
  clientOverrides = {},
  phase = 'connected',
  retryExpired = false,
  agentOverrides = {},
  academicAgentOverrides = {},
) {
  const client = {
    baseUrl: new URL('https://v.hbu.cn'),
    webVpnUrl(target) {
      const url = new URL(target);
      const cas = url.hostname === 'cas.hbu.edu.cn';
      const root = url.protocol === 'https:'
        ? (cas ? CAS_TARGET_ROOT : TARGET_ROOT)
        : (cas ? HTTP_CAS_TARGET_ROOT : HTTP_TARGET_ROOT);
      return `https://v.hbu.cn${root}${url.pathname.slice(1)}${url.search}`;
    },
    async requestWebVpnPath(path) {
      return {
        response: new Response('ok', { status: 200, headers: { 'content-type': 'text/plain' } }),
        clientSetCookies: [],
        resourceUrl: new URL(path, 'https://v.hbu.cn'),
      };
    },
    ...clientOverrides,
  };
  const agent = {
    phase,
    client,
    refreshes: 0,
    async requestWithSession(request, isSessionExpired) {
      let result = await request(client);
      if (isSessionExpired(result) && retryExpired) {
        this.refreshes += 1;
        result = await request(client);
      }
      assert.equal(isSessionExpired(result), false);
      return result;
    },
    ...agentOverrides,
  };
  const entrySession = {
    run: operation => operation(),
    async prepare() {
      return academicAgentOverrides.prepareBrowserSession?.();
    },
    isUnavailable(error) {
      return error instanceof CasAcademicUnavailableError;
    },
    recoveryUrl(gatewayOrigin) {
      const url = new URL('/', gatewayOrigin);
      url.port = '';
      url.searchParams.set('academicReturn', gatewayOrigin.href);
      return url;
    },
  };
  const server = createGatewayServer({
    agent,
    entrySession,
    publicOrigin: PUBLIC_ORIGIN,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.onTestFinished(() => server.close());
  const address = server.address();
  return { server, agent, url: `http://127.0.0.1:${address.port}/` };
}
