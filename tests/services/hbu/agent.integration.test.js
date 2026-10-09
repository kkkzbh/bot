import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { test } from 'vitest';
import { encryptPassword } from '../../../services/hbu/crypto.mjs';
import { HbuClient } from '../../../services/hbu/hbu-client.mjs';
import { WebVpnAgent } from '../../../services/hbu/agent.mjs';
import { EncryptedSessionStore } from '../../../services/hbu/session-store.mjs';

test('password encryption matches the WEngine browser implementation', () => {
  assert.equal(
    encryptPassword('testPass123'),
    '77726476706e6973617765736f6d6521f26dc874ab5a9d3981862b',
  );
});

test('agent completes the HBU SMS challenge state machine', async (t) => {
  let authenticated = false;
  let smsRequests = 0;
  const upstream = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    const body = await readBody(request);
    if (url.pathname === '/user/info') {
      if (!authenticated) {
        response.writeHead(302, { location: '/login' });
        response.end();
      } else {
        json(response, { wrdvpnKey: 'wrdvpnisthebest!', wrdvpnIV: 'wrdvpnisthebest!' });
      }
    } else if (url.pathname === '/login') {
      response.setHeader('set-cookie', 'wengine_ticket=abc; Path=/; HttpOnly');
      response.end('<input name="_csrf" value="csrf-1"><input name="captcha_id" value="captcha-1">');
    } else if (url.pathname === '/do-login') {
      const form = new URLSearchParams(body);
      assert.equal(form.get('username'), 'student');
      assert.equal(form.get('password'), encryptPassword('testPass123'));
      assert.match(request.headers.cookie, /wengine_ticket=abc/);
      json(response, { success: false, error: 'NEED_TWO_STEP', phone: '13800138000' });
    } else if (url.pathname === '/smscode/image') {
      json(response, { p: 'data:image/png;base64,AA==', s: 'data:image/png;base64,AQ==', h: 48 });
    } else if (url.pathname === '/smscode/verify') {
      const form = new URLSearchParams(body);
      assert.equal(form.get('w'), '180');
      assert.equal(form.get('t'), '640');
      assert.equal(form.get('locations[0][x]'), '10');
      assert.equal(form.get('locations[0][y]'), '20');
      assert.equal(form.get('locations[1][x]'), '100');
      assert.equal(form.get('locations[1][y]'), '21');
      assert.equal(form.get('locations[2][x]'), '190');
      assert.equal(form.get('locations[2][y]'), '20');
      assert.equal([...form.keys()].filter((key) => key.startsWith('locations[')).length, 6);
      json(response, { success: true });
    } else if (url.pathname === '/send-sms/') {
      const form = new URLSearchParams(body);
      assert.equal(form.get('username'), '13800138000');
      smsRequests += 1;
      json(response, { success: true });
    } else if (url.pathname === '/do-second-login') {
      const form = new URLSearchParams(body);
      assert.equal(form.get('code'), '123456');
      authenticated = true;
      response.setHeader('set-cookie', 'wengine_session=valid-session; Path=/; HttpOnly');
      json(response, { success: true, url: '/' });
    } else {
      response.writeHead(404).end();
    }
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  t.onTestFinished(() => upstream.close());

  const address = upstream.address();
  const cookieSnapshots = [];
  const client = new HbuClient({
    baseUrl: `http://127.0.0.1:${address.port}`,
    onCookiesChanged: async (cookies) => cookieSnapshots.push(cookies),
  });
  const notifications = [];
  const notifier = {
    subscriptions: [],
    async notify(value) { notifications.push(value); },
  };
  const agent = new WebVpnAgent({
    client,
    notifier,
    credentials: { username: 'student', password: 'testPass123' },
    checkIntervalMs: 60_000,
  });
  await agent.start();
  assert.equal(agent.publicStatus().challenge.type, 'sms');
  await agent.beginSmsChallenge();
  assert.equal(agent.publicStatus().challenge.type, 'sms_slider');
  await assert.rejects(
    () => agent.submitSmsSlider({
      width: 180,
      elapsedMs: 0,
      locations: [{ x: 10, y: 20 }, { x: 190, y: 20 }],
    }),
    /Invalid slider duration/,
  );
  await agent.submitSmsSlider({
    width: 180,
    elapsedMs: 640,
    locations: [{ x: 10, y: 20 }, { x: 100, y: 21 }, { x: 190, y: 20 }],
  });
  assert.equal(agent.publicStatus().challenge.type, 'sms_code');
  assert.equal(smsRequests, 1);
  await agent.beginSmsChallenge();
  assert.equal(agent.publicStatus().challenge.type, 'sms_slider');
  await agent.submitSmsSlider({
    width: 180,
    elapsedMs: 640,
    locations: [{ x: 10, y: 20 }, { x: 100, y: 21 }, { x: 190, y: 20 }],
  });
  assert.equal(agent.publicStatus().challenge.type, 'sms_code');
  assert.equal(smsRequests, 2);
  await agent.submitSecondFactor('123456');
  assert.equal(agent.publicStatus().phase, 'connected');
  assert.equal(client.webVpnUrl('https://example.edu/a?q=1').startsWith(`http://127.0.0.1:${address.port}/https/`), true);
  assert.equal(notifications.length, 1);
  assert.equal(cookieSnapshots.some((cookies) => cookies.some(([name]) => name === 'wengine_session')), true);
  agent.stop();
});

test('agent automatically solves the WebVPN slider and sends the SMS', async () => {
  const slider = {
    background: 'data:image/png;base64,background',
    piece: 'data:image/png;base64,piece',
    top: 48,
  };
  const motion = {
    width: 135,
    elapsedMs: 820,
    locations: [{ x: 100, y: 240 }, { x: 235, y: 240 }],
  };
  const calls = [];
  const client = {
    phone: '13800138000',
    async checkSession() { return false; },
    async checkResourceSession() { return false; },
    async clearCookies() { calls.push('clear'); },
    async login() {
      calls.push('login');
      return { success: false, error: 'NEED_TWO_STEP', phone: this.phone };
    },
    async loadSmsSlider() {
      calls.push('slider');
      return slider;
    },
    async verifySmsSlider(payload) {
      calls.push(['verify', payload]);
      return { success: true };
    },
    async sendSms() {
      calls.push('send');
      return { success: true };
    },
  };
  const agent = new WebVpnAgent({
    client,
    notifier: { subscriptions: [], async notify() {} },
    credentials: { username: 'student', password: 'secret' },
    smsSliderSolver: async (actualSlider) => {
      assert.deepEqual(actualSlider, slider);
      calls.push('solve');
      return motion;
    },
  });

  await agent.start();

  assert.deepEqual(calls, [
    'clear',
    'login',
    'slider',
    'solve',
    ['verify', motion],
    'send',
  ]);
  assert.equal(agent.publicStatus().challenge.type, 'sms_code');
  assert.match(agent.publicStatus().message, /已自动发送/);
  agent.stop();
});

test('agent restores a persisted HBU session without primary login', async (t) => {
  let loginRequests = 0;
  const upstream = createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/user/info') {
      assert.match(request.headers.cookie, /wengine_session=persisted-session/);
      json(response, { wrdvpnKey: 'wrdvpnisthebest!', wrdvpnIV: 'wrdvpnisthebest!' });
      return;
    }
    if (url.pathname.startsWith('/https/') || url.pathname.startsWith('/http/')) {
      response.end('academic resource available');
      return;
    }
    loginRequests += 1;
    response.writeHead(500).end();
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  t.onTestFinished(() => upstream.close());

  const address = upstream.address();
  const client = new HbuClient({
    baseUrl: `http://127.0.0.1:${address.port}`,
    initialCookies: [['wengine_session', 'persisted-session']],
  });
  const agent = new WebVpnAgent({
    client,
    notifier: { subscriptions: [], async notify() {} },
    credentials: { username: 'student', password: 'unused' },
    checkIntervalMs: 60_000,
  });
  await agent.start();
  assert.equal(agent.publicStatus().phase, 'connected');
  assert.equal(loginRequests, 0);
  agent.stop();
});

test('expired verification pauses maintenance until one explicit login request', async () => {
  let now = 10000;
  let logins = 0;
  let sent = 0;
  let submitted = 0;
  const agent = new WebVpnAgent({
    client: {
      async checkSession() { return false; },
      async clearCookies() {},
      async login() {
        logins++;
        return { success: false, error: 'NEED_TWO_STEP', phone: '13800138000' };
      },
      async loadSmsSlider() { return {}; },
      async verifySmsSlider() { return { success: true }; },
      async sendSms() { sent++; return { success: true }; },
      async submitSecondFactor() { submitted++; return { success: true }; },
    },
    notifier: { subscriptions: [], async notify() {} },
    credentials: { username: 'student', password: 'secret' },
    maintainSession: false,
    now: () => now,
    smsSliderSolver: async () => ({ width: 100, elapsedMs: 500, locations: [{ x: 0, y: 0 }, { x: 100, y: 0 }] }),
  });
  await agent.start();
  assert.equal(sent, 1);
  now += 10 * 60000;
  await agent.ensureSession();
  assert.equal(agent.phase, 'challenge');
  now++;
  await assert.rejects(agent.submitSecondFactor('123456'), /No second-factor challenge/);
  assert.equal(submitted, 0);
  assert.equal(agent.phase, 'verification_required');
  for (let tick = 0; tick < 288; tick++) {
    now += 5 * 60000;
    agent.publicStatus();
    await agent.ensureSession();
  }
  assert.equal(sent, 1);
  assert.equal(logins, 1);
  assert.equal(agent.sessionUnavailableError().code, 'webvpn_interaction_required');
  assert.equal(agent.sessionUnavailableError().challenge, 'expired');
  await agent.restartLogin();
  assert.equal(sent, 2);
  assert.equal(logins, 2);
  await assert.rejects(agent.restartLogin(), /当前无需重新登录/);
  assert.equal(sent, 2);
});

test('management health does not hide an expired resource session', async () => {
  let clears = 0;
  let logins = 0;
  const client = {
    phone: null,
    async checkSession() { return true; },
    async checkResourceSession() { return false; },
    async clearCookies() { clears += 1; },
    async login() {
      logins += 1;
      return { success: false, error: 'NEED_TWO_STEP', phone: '13800138000' };
    },
  };
  const agent = new WebVpnAgent({
    client,
    notifier: { subscriptions: [], async notify() {} },
    credentials: { username: 'student', password: 'secret' },
  });
  await agent.start();
  assert.equal(clears, 1);
  assert.equal(logins, 1);
  assert.equal(agent.publicStatus().phase, 'challenge');
  assert.equal(agent.publicStatus().challenge.type, 'sms');
  agent.stop();
});

test('expired resource requests reconnect once and retry through the shared agent', async () => {
  let clears = 0;
  let logins = 0;
  const client = {
    async checkSession() { return true; },
    async checkResourceSession() { return true; },
    async clearCookies() { clears += 1; },
    async login() {
      logins += 1;
      return { success: true };
    },
  };
  const agent = new WebVpnAgent({
    client,
    notifier: { subscriptions: [], async notify() {} },
    credentials: { username: 'student', password: 'secret' },
  });
  agent.setConnected();
  const makeRequest = () => {
    let requests = 0;
    return async () => ({ expired: ++requests === 1, requests });
  };

  const [first, second] = await Promise.all([
    agent.requestWithSession(makeRequest(), (result) => result.expired),
    agent.requestWithSession(makeRequest(), (result) => result.expired),
  ]);
  assert.equal(first.requests, 2);
  assert.equal(second.requests, 2);
  assert.equal(clears, 1);
  assert.equal(logins, 1);
  assert.equal(agent.publicStatus().phase, 'connected');
});

test('expired resource requests expose a newly required login interaction', async () => {
  const client = {
    phone: null,
    async clearCookies() {},
    async login() { return { success: false, error: 'NEED_TWO_STEP', phone: '13800138000' }; },
  };
  const agent = new WebVpnAgent({
    client,
    notifier: { subscriptions: [], async notify() {} },
    credentials: { username: 'student', password: 'secret' },
  });
  agent.setConnected();

  await assert.rejects(
    () => agent.requestWithSession(async () => ({ expired: true }), (result) => result.expired),
    (error) => {
      assert.equal(error.code, 'webvpn_interaction_required');
      assert.equal(error.challenge, 'sms');
      return true;
    },
  );
});

test('disconnected resource requests expose the current interaction requirement', async () => {
  const client = {
    phone: null,
    async clearCookies() {},
    async login() { return { success: false, error: 'NEED_TWO_STEP', phone: '13800138000' }; },
  };
  const agent = new WebVpnAgent({
    client,
    notifier: { subscriptions: [], async notify() {} },
    credentials: { username: 'student', password: 'secret' },
  });
  agent.setChallenge('sms', '需要短信双重验证');

  await assert.rejects(
    () => agent.requestWithSession(async () => ({ expired: false }), (result) => result.expired),
    (error) => {
      assert.equal(error.code, 'webvpn_interaction_required');
      assert.equal(error.challenge, 'sms');
      assert.equal(error.message, '需要短信双重验证');
      return true;
    },
  );
});

test('encrypted session store round-trips cookies and rejects tampering', async (t) => {
  await fs.mkdir(path.join(process.cwd(), '.runtime/tmp'), { recursive: true });
  const stateDirectory = await fs.mkdtemp(path.join(process.cwd(), '.runtime/tmp', 'hbu-session-store-'));
  t.onTestFinished(() => fs.rm(stateDirectory, { recursive: true, force: true }));
  const options = {
    stateDirectory,
    key: randomBytes(32),
    username: 'student',
  };
  const cookies = [
    ['wengine_ticket', 'ticket-value'],
    ['wengine_session', 'session-value=='],
  ];
  const store = new EncryptedSessionStore(options);
  await store.save(cookies);

  const sessionFile = path.join(stateDirectory, 'hbu-session.enc');
  const encoded = await fs.readFile(sessionFile, 'utf8');
  assert.equal(encoded.includes('student'), false);
  assert.equal(encoded.includes('ticket-value'), false);
  assert.equal((await fs.stat(sessionFile)).mode & 0o777, 0o600);
  assert.deepEqual(await new EncryptedSessionStore(options).load(), cookies);

  const envelope = JSON.parse(encoded);
  envelope.ciphertext = `${envelope.ciphertext[0] === 'A' ? 'B' : 'A'}${envelope.ciphertext.slice(1)}`;
  await fs.writeFile(sessionFile, `${JSON.stringify(envelope)}\n`, { mode: 0o600 });
  await assert.rejects(
    () => new EncryptedSessionStore(options).load(),
    /failed authentication/,
  );
});

async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

function json(response, value) {
  response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify(value));
}
