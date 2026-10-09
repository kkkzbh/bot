import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'vitest';

import { CasAcademicAgent, CasAcademicUnavailableError } from '../../../services/hbu/cas-agent.mjs';
import { EncryptedCasSessionStore } from '../../../services/hbu/cas-session-store.mjs';
import { CasArithmeticCaptchaSolver } from '../../../services/hbu/captcha-solver.mjs';

test('CAS agent completes local captcha, iPhone SMS, ticket, and academic login', async () => {
  const requests = [];
  let authenticated = false;
  const client = {
    async requestResource(target, options) {
      const url = new URL(target);
      requests.push({ url: url.href, options });
      if (url.hostname === 'zhjw.hbu.cn' && url.pathname === '/index.jsp') {
        return authenticated
          ? resource(200, '<title>URP综合教务系统首页</title><div>个人管理 成绩</div>')
          : resource(200, '<title>登录</title><input name="password"><form action="/sigin">');
      }
      if (url.hostname === 'zhjw.hbu.cn' && url.pathname === '/student/rollManagement/rollInfo/index') {
        return resource(200, identityPage('20231202051'));
      }
      if (url.hostname === 'zhjw.hbu.cn' && url.pathname === '/login' && url.searchParams.has('ticket')) {
        authenticated = true;
        return resource(200, '<title>教务登录跳转</title><div>正在进入系统</div>', {
          cookies: ['JSESSIONID=academic-session; Path=/; HttpOnly'],
        });
      }
      if (url.pathname === '/lyuapServer/kaptcha') {
        return resource(200, JSON.stringify({ uid: 'captcha-1', content: 'data:image/png;base64,AA==' }), {
          contentType: 'application/json',
          cookies: ['CASSESSION=one; Path=/; HttpOnly'],
        });
      }
      if (url.pathname === '/lyuapServer/login/mobile/generateCode') {
        assert.deepEqual(JSON.parse(options.body.toString()), {
          mobile: '13800138000',
          username: '13800138000',
          module: '3',
          code: '14',
          id: 'captcha-1',
        });
        assert.match(options.headers.token, /^[a-f0-9]+$/);
        return resource(200, JSON.stringify({ meta: { success: true } }), { contentType: 'application/json' });
      }
      if (url.pathname === '/lyuapServer/sms/validateCode') {
        assert.deepEqual(JSON.parse(options.body.toString()), { mobile: '13800138000', code: '123456' });
        return resource(200, JSON.stringify({
          meta: { success: true },
          data: { userName: 'temporary-user', passWord: 'temporary-password', service: 'ignored' },
        }), { contentType: 'application/json' });
      }
      if (url.pathname === '/lyuapServer/v1/tickets') {
        const form = new URLSearchParams(options.body.toString());
        assert.equal(form.get('service'), 'https://zhjw.hbu.cn/login');
        assert.equal(form.get('loginType'), '2');
        assert.equal(options.clientCookies.some(([name]) => name === 'CASSESSION'), true);
        return resource(201, JSON.stringify({ ticket: 'ST-redacted', tgt: 'TGT-redacted' }), { contentType: 'application/json' });
      }
      throw new Error(`Unexpected resource ${url.href}`);
    },
  };
  const persisted = [];
  const agent = new CasAcademicAgent({
    webVpnAgent: {
      phase: 'connected',
      async requestWithSession(request) { return request(client); },
    },
    captchaSolver: {
      async solve() { return { expression: '2*7', answer: 14, confidence: 1, latencyMs: 12 }; },
    },
    sessionStore: {
      async load() { return { cookies: [], authenticatedAt: null }; },
      async save(value) { persisted.push(structuredClone(value)); },
    },
    expectedStudentId: '20231202051',
    mobile: '13800138000',
    callbackToken: 'a'.repeat(48),
    callbackPublicOrigin: 'https://km6.example:10000',
  });

  await agent.startLogin();
  assert.equal(agent.publicStatus().phase, 'awaiting_sms');
  assert.equal(agent.publicStatus().message.includes('138****8000'), true);
  await agent.ingestSmsMessage('【河北大学】验证码 123456，五分钟内有效');
  assert.equal(agent.publicStatus().phase, 'ready');
  assert.equal(agent.publicStatus().academic.title, 'URP综合教务系统首页');
  assert.equal(agent.publicStatus().lastCallbackStatus, 'CAS 登录和教务系统访问成功');
  assert.equal(persisted.at(-1).cookies.some((cookie) => cookie.name === 'CASTGC'), true);
  assert.equal(persisted.at(-1).cookies.some((cookie) => cookie.name === 'JSESSIONID'), true);
  assert.equal(requests.some((request) => request.url.includes('ticket=ST-redacted')), true);
});

test('local CAS arithmetic captcha solver recognizes a real challenge', async () => {
  const solver = new CasArithmeticCaptchaSolver();
  const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGQAAAAZCAYAAADHXotLAAACm0lEQVR4Xu2Y60uTURjA/Qf6CyOIRIS+RB+kQKWLRUUEMWIQEQwK0zSKzNsyxTnnihLbnO6i1ditaXPu6tYuT+/ziGM+wzf3dt51PpwfPLyc25fnxznPe04XKKSii3co/i9KiGQoIZKhhEjGMSF7pTwsxTbh1dZHGAutwIeIFxKFdPMUqfkZyYJ91A/WASfc6rXDze5ZeNi3CK+feCARzvLpUtIQEs2lYCS4DMMBZ0uYyd0hH4UI+s9OnhiD56bgqyvGl0gHCTmolGlHYPIXoj7YLxegVq9B6iBHbTMRKcQ66AS3/Ye2GzJQLlWhVKxA9Ns+jFhWScr9S/N8iXSQEM+vMMmY+P6FRHQSkUJOopAtk5ChHjsfkg4SMhteIyGBdJyPm46ZQnCXYO0Ys66RkLe2dT7FEH22M6eOdiEh4yE3CcEj6nNym9ovqaivw04xw9cIxQwhvH48uLwAjoltqFXrfKoheNL1ol1IyIvAYTF3xv0tBR0LvSgpR8k/bRiFC7nRPQOTzzagWunscWwEEoK7AZM/r+0ILOhVrY7gF9vYP6f9/oqAJ/xv8a8Uc78h5NmFR/1LJGbq+QafIh0k5J1WzDHxRe1vqxlsY/9o0HWsXySikq/H3k6RhNy5OMeHDMGPJb1oFxKykghS4gtMCLaxH3eQWXRCyG4if3h0XZjhQ4bgSdeLdiEheBvXO7LwaxYihTy+7gKvOw6pZIHqRT5TBv9qEixXHCTEdu8TXyIdjZv6cjzQUtCPdgc+qZiFSCG8mDfH7d73kIzm+BLpaAip1+vgS0Xocoh/VuNbbnrXwp1iJiKFxLRb+ZunXnq/unZ+mo4oy1UHTA9vQjZd4tOlRL32SoYSIhlKiGQoIZKhhEiGEiIZSohk/AFik+mvsnSlWQAAAABJRU5ErkJggg==';
  const result = await solver.solve(image);
  assert.deepEqual(
    { expression: result.expression, answer: result.answer, confidence: result.confidence },
    { expression: '6+3', answer: 9, confidence: 1 },
  );
  assert.equal(Number.isInteger(result.latencyMs), true);
});

test('CAS agent exchanges a persisted TGT for a new academic ticket without SMS', async () => {
  let authenticated = false;
  let captchaCalls = 0;
  const client = {
    async requestResource(target, options) {
      const url = new URL(target);
      if (url.hostname === 'zhjw.hbu.cn' && url.pathname === '/index.jsp') {
        return authenticated
          ? resource(200, '<title>URP综合教务系统首页</title><div>个人管理 成绩</div>')
          : resource(200, '<title>登录</title><input name="password"><form action="/sigin">');
      }
      if (url.hostname === 'zhjw.hbu.cn' && url.pathname === '/student/rollManagement/rollInfo/index') {
        return resource(200, identityPage('20231202051'));
      }
      if (url.pathname === '/lyuapServer/v1/tickets/TGT-persisted') {
        const form = new URLSearchParams(options.body.toString());
        assert.equal(form.get('service'), 'https://zhjw.hbu.cn/login');
        assert.equal(form.get('loginToken'), 'loginToken');
        return resource(200, JSON.stringify('ST-reused-ticket'), { contentType: 'application/json' });
      }
      if (url.hostname === 'zhjw.hbu.cn' && url.pathname === '/login' && url.searchParams.get('ticket') === 'ST-reused-ticket') {
        authenticated = true;
        return resource(200, '<title>教务登录跳转</title><div>正在进入系统</div>');
      }
      throw new Error(`Unexpected resource ${url.href}`);
    },
  };
  const agent = new CasAcademicAgent({
    webVpnAgent: { async requestWithSession(request) { return request(client); } },
    captchaSolver: { async solve() { captchaCalls += 1; throw new Error('captcha must not run'); } },
    sessionStore: {
      async load() {
        return {
          cookies: [{ origin: 'https://cas.hbu.edu.cn', name: 'CASTGC', value: 'TGT-persisted' }],
          authenticatedAt: null,
        };
      },
      async save() {},
    },
    expectedStudentId: '20231202051',
    mobile: '13800138000',
    callbackToken: 'b'.repeat(48),
    callbackPublicOrigin: 'https://km6.example:10000',
  });
  await agent.initialize();
  assert.equal(agent.publicStatus().phase, 'ready');
  assert.equal(captchaCalls, 0);
});

test('CAS agent rejects a foreign WEngine identity and restores the configured student through CAS', async () => {
  let activeStudentId = '20251202045';
  const client = {
    async requestResource(target) {
      const url = new URL(target);
      if (url.pathname === '/index.jsp') {
        return resource(200, '<title>URP综合教务系统首页</title><div>个人管理 成绩</div>');
      }
      if (url.pathname === '/student/rollManagement/rollInfo/index') {
        return resource(200, identityPage(activeStudentId));
      }
      if (url.pathname === '/lyuapServer/v1/tickets/TGT-owner') {
        return resource(200, 'ST-owner', { contentType: 'text/plain' });
      }
      if (url.pathname === '/login' && url.searchParams.get('ticket') === 'ST-owner') {
        activeStudentId = '20231202051';
        return resource(200, '<title>教务登录跳转</title>');
      }
      throw new Error(`Unexpected resource ${url.href}`);
    },
  };
  const persisted = [];
  const agent = new CasAcademicAgent({
    webVpnAgent: { async requestWithSession(request) { return request(client); } },
    captchaSolver: { async solve() { throw new Error('captcha must not run'); } },
    sessionStore: {
      async load() {
        return {
          cookies: [
            { origin: 'https://cas.hbu.edu.cn', name: 'CASTGC', value: 'TGT-owner' },
            { origin: 'https://zhjw.hbu.cn', name: 'JSESSIONID', value: 'foreign-session' },
          ],
          authenticatedAt: '2026-08-08T00:00:00.000Z',
        };
      },
      async save(value) { persisted.push(structuredClone(value)); },
    },
    expectedStudentId: '20231202051',
    mobile: '13800138000',
    callbackToken: 'f'.repeat(48),
    callbackPublicOrigin: 'https://km6.example:10000',
  });

  await agent.initialize();

  assert.equal(agent.publicStatus().phase, 'ready');
  assert.equal(agent.publicStatus().academic.studentId, '20231202051');
  assert.equal(activeStudentId, '20231202051');
  assert.equal(
    persisted.some((state) => state.cookies.some((cookie) => cookie.value === 'foreign-session')),
    false,
  );
});

test('CAS agent prepares the shared academic browser session from a saved TGT', async () => {
  const requests = [];
  let authenticated = false;
  const client = {
    async requestResource(target, options) {
      const url = new URL(target);
      requests.push(url.href);
      if (url.hostname === 'zhjw.hbu.cn' && url.pathname === '/index.jsp') {
        return authenticated
          ? resource(200, '<title>URP综合教务系统首页</title><div>个人管理 成绩</div>')
          : resource(200, '<title>登录</title><input name="password"><form action="/sigin">');
      }
      if (url.hostname === 'zhjw.hbu.cn' && url.pathname === '/student/rollManagement/rollInfo/index') {
        return resource(200, identityPage('20231202051'));
      }
      if (url.pathname === '/lyuapServer/v1/tickets/TGT-browser') {
        const form = new URLSearchParams(options.body.toString());
        assert.equal(form.get('service'), 'https://zhjw.hbu.cn/login');
        return resource(200, 'ST-browser-once', { contentType: 'text/plain' });
      }
      if (url.hostname === 'zhjw.hbu.cn' && url.pathname === '/login' && url.searchParams.get('ticket') === 'ST-browser-once') {
        authenticated = true;
        return resource(200, '<title>教务登录跳转</title><div>正在进入系统</div>');
      }
      throw new Error(`Unexpected resource ${url.href}`);
    },
  };
  const agent = new CasAcademicAgent({
    webVpnAgent: { async requestWithSession(request) { return request(client); } },
    captchaSolver: { async solve() { throw new Error('captcha must not run'); } },
    sessionStore: {
      async load() {
        return {
          cookies: [{ origin: 'https://cas.hbu.edu.cn', name: 'CASTGC', value: 'TGT-browser' }],
          authenticatedAt: null,
        };
      },
      async save() {},
    },
    expectedStudentId: '20231202051',
    mobile: '13800138000',
    callbackToken: 'd'.repeat(48),
    callbackPublicOrigin: 'https://km6.example:10000',
  });

  await agent.initialize();
  await agent.prepareBrowserSession();
  assert.equal(agent.publicStatus().phase, 'ready');
  assert.equal(requests.some((url) => url.includes('ticket=ST-browser-once')), true);
});

test('CAS agent starts automatic SMS recovery when the browser session cannot be restored', async () => {
  const requests = [];
  const client = {
    async requestResource(target, options) {
      const url = new URL(target);
      requests.push(url.pathname);
      if (url.hostname === 'zhjw.hbu.cn' && url.pathname === '/index.jsp') {
        return resource(200, '<title>登录</title><input name="password"><form action="/sigin">');
      }
      if (url.pathname === '/lyuapServer/kaptcha') {
        return resource(200, JSON.stringify({ uid: 'captcha-browser', content: 'data:image/png;base64,AA==' }), {
          contentType: 'application/json',
        });
      }
      if (url.pathname === '/lyuapServer/login/mobile/generateCode') {
        assert.deepEqual(JSON.parse(options.body.toString()), {
          mobile: '13800138000',
          username: '13800138000',
          module: '3',
          code: '9',
          id: 'captcha-browser',
        });
        return resource(200, JSON.stringify({ meta: { success: true } }), { contentType: 'application/json' });
      }
      throw new Error(`Unexpected resource ${url.href}`);
    },
  };
  const agent = new CasAcademicAgent({
    webVpnAgent: { async requestWithSession(request) { return request(client); } },
    captchaSolver: { async solve() { return { expression: '3*3', answer: 9, confidence: 1, latencyMs: 1 }; } },
    sessionStore: {
      async load() { return { cookies: [], authenticatedAt: null }; },
      async save() {},
    },
    expectedStudentId: '20231202051',
    mobile: '13800138000',
    callbackToken: 'e'.repeat(48),
    callbackPublicOrigin: 'https://km6.example:10000',
  });

  await agent.initialize();
  await assert.rejects(() => agent.prepareBrowserSession(), CasAcademicUnavailableError);
  assert.equal(agent.publicStatus().phase, 'awaiting_sms');
  assert.equal(requests.includes('/lyuapServer/login/mobile/generateCode'), true);
});

test('CAS agent owns cookies for brokered academic requests', async () => {
  const requests = [];
  const client = {
    async requestResource(target, options) {
      const url = new URL(target);
      requests.push({ url: url.href, cookies: options.clientCookies });
      if (url.pathname === '/index.jsp') {
        return resource(200, '<title>URP综合教务系统首页</title><div>个人管理 成绩</div>');
      }
      if (url.pathname === '/student/rollManagement/rollInfo/index') {
        return resource(200, identityPage('20231202051'));
      }
      if (url.pathname === '/student/integratedQuery/scoreQuery/thisTermScores/data') {
        return resource(200, '{"scores":[]}', { contentType: 'application/json' });
      }
      throw new Error(`Unexpected resource ${url.href}`);
    },
  };
  const agent = new CasAcademicAgent({
    webVpnAgent: { async requestWithSession(request) { return request(client); } },
    captchaSolver: { async solve() { throw new Error('captcha must not run'); } },
    sessionStore: {
      async load() {
        return {
          cookies: [{ origin: 'https://zhjw.hbu.cn', name: 'JSESSIONID', value: 'agent-owned' }],
          authenticatedAt: '2026-08-06T00:00:00.000Z',
        };
      },
      async save() {},
    },
    expectedStudentId: '20231202051',
    mobile: '13800138000',
    callbackToken: 'c'.repeat(48),
    callbackPublicOrigin: 'https://km6.example:10000',
  });

  await agent.initialize();
  const response = await agent.requestAcademicResource(
    'https://zhjw.hbu.cn/student/integratedQuery/scoreQuery/thisTermScores/data',
    { clientCookies: [['JSESSIONID', 'caller-controlled']] },
  );

  assert.equal(response.status, 200);
  assert.equal(response.body.toString(), '{"scores":[]}');
  assert.deepEqual(requests.at(-1).cookies, [['JSESSIONID', 'agent-owned']]);
});

test('CAS session store encrypts domain-scoped cookies', async (t) => {
  await fs.mkdir(path.join(process.cwd(), '.runtime/tmp'), { recursive: true });
  const directory = await fs.mkdtemp(path.join(process.cwd(), '.runtime/tmp', 'hbu-cas-session-'));
  t.onTestFinished(() => fs.rm(directory, { recursive: true, force: true }));
  const options = { stateDirectory: directory, key: randomBytes(32), mobile: '13800138000' };
  const state = {
    cookies: [
      { origin: 'https://cas.hbu.edu.cn', name: 'CASTGC', value: 'secret-tgt' },
      { origin: 'https://zhjw.hbu.cn', name: 'JSESSIONID', value: 'secret-session' },
    ],
    authenticatedAt: '2026-08-06T00:00:00.000Z',
  };
  const store = new EncryptedCasSessionStore(options);
  await store.save(state);
  const encoded = await fs.readFile(path.join(directory, 'hbu-cas-session.enc'), 'utf8');
  assert.equal(encoded.includes('secret-tgt'), false);
  assert.deepEqual(await new EncryptedCasSessionStore(options).load(), state);
});

function resource(status, body, options = {}) {
  return {
    response: new Response(body, {
      status,
      headers: { 'content-type': options.contentType ?? 'text/html; charset=UTF-8' },
    }),
    clientSetCookies: options.cookies ?? [],
    redirect: options.redirect ?? null,
  };
}

function identityPage(studentId) {
  return `<div class="profile-info-name">学号</div><div class="profile-info-value">${studentId}</div>`;
}
