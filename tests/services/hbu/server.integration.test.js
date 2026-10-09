import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';
import { WebVpnAgent } from '../../../services/hbu/agent.mjs';
import { createAgentServer } from '../../../services/hbu/server.mjs';

test('static assets require revalidation', async (t) => {
  const agent = {
    publicStatus() {
      return {
        phase: 'connected',
        message: 'connected',
        challenge: null,
        lastConnectedAt: null,
        lastCheckAt: null,
        pushConfigured: false,
      };
    },
  };
  const academicAgent = fakeAcademicAgent();
  const notifier = { publicKey: '', subscriptions: [] };
  const publicDirectory = fileURLToPath(new URL('../../../services/hbu/public/', import.meta.url));
  const server = createAgentServer({
    webVpnController: fakeWebVpnController(agent),
    academicAgent,
    notifier,
    publicDirectory,
  });
  await listen(server);
  t.onTestFinished(() => server.close());

  const address = server.address();
  const response = await fetch(`http://127.0.0.1:${address.port}/app.js`);

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-cache');
  assert.match(await response.text(), /returnTarget/);

  const indexResponse = await fetch(`http://127.0.0.1:${address.port}/`);
  assert.match(await indexResponse.text(), /app\.js\?v=20260806-2/);
});

test('slider images are loaded separately from the lightweight status payload', async (t) => {
  const background = Buffer.from('background-image');
  const piece = Buffer.from('piece-image');
  const agent = new WebVpnAgent({
    client: {},
    notifier: { subscriptions: [], async notify() {} },
    credentials: { username: 'student', password: 'secret' },
  });
  agent.slider = {
    background: `data:image/png;base64,${background.toString('base64')}`,
    piece: `data:image/png;base64,${piece.toString('base64')}`,
    top: 42,
  };
  agent.setChallenge('sms_slider', '请完成滑块验证', { slider: agent.slider }, false);
  const server = createAgentServer({
    webVpnController: fakeWebVpnController(agent),
    academicAgent: fakeAcademicAgent(),
    notifier: { publicKey: '', subscriptions: [] },
    publicDirectory: fileURLToPath(new URL('../../../services/hbu/public/', import.meta.url)),
  });
  await listen(server);
  t.onTestFinished(() => server.close());
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const status = await (await fetch(`${baseUrl}/api/status`)).json();
  assert.equal(JSON.stringify(status).includes(background.toString('base64')), false);
  assert.match(status.challenge.slider.background, /^\/api\/challenge\/sms\/background\?id=[0-9a-f-]+$/);
  const backgroundResponse = await fetch(`${baseUrl}${status.challenge.slider.background}`);
  assert.equal(backgroundResponse.headers.get('cache-control'), 'private, max-age=300, immutable');
  assert.deepEqual(Buffer.from(await backgroundResponse.arrayBuffer()), background);
  assert.deepEqual(Buffer.from(await (await fetch(`${baseUrl}${status.challenge.slider.piece}`)).arrayBuffer()), piece);

  const previousBackgroundUrl = status.challenge.slider.background;
  const nextBackground = Buffer.from('next-background-image');
  agent.slider = {
    background: `data:image/png;base64,${nextBackground.toString('base64')}`,
    piece: `data:image/png;base64,${piece.toString('base64')}`,
    top: 43,
  };
  agent.setChallenge('sms_slider', '请重新完成滑块验证', { slider: agent.slider }, false);
  const nextStatus = await (await fetch(`${baseUrl}/api/status`)).json();

  assert.notEqual(nextStatus.challenge.id, status.challenge.id);
  assert.equal((await fetch(`${baseUrl}${previousBackgroundUrl}`)).status, 409);
  assert.deepEqual(
    Buffer.from(await (await fetch(`${baseUrl}${nextStatus.challenge.slider.background}`)).arrayBuffer()),
    nextBackground,
  );

  const anotherAgent = new WebVpnAgent({
    client: {},
    notifier: { subscriptions: [], async notify() {} },
    credentials: { username: 'student', password: 'secret' },
  });
  anotherAgent.slider = agent.slider;
  anotherAgent.setChallenge('sms_slider', '请完成滑块验证', { slider: anotherAgent.slider }, false);
  assert.notEqual(anotherAgent.publicStatus().challenge.id, agent.publicStatus().challenge.id);
});

test('iPhone CAS callback accepts only the configured secret path', async (t) => {
  const messages = [];
  const academicAgent = fakeAcademicAgent({
    canIngestSmsMessage() { return true; },
    async ingestSmsMessage(message) { messages.push(message); },
  });
  const server = createAgentServer({
    webVpnController: fakeWebVpnController({ publicStatus: () => ({ phase: 'connected' }) }),
    academicAgent,
    notifier: { publicKey: '', subscriptions: [] },
    publicDirectory: fileURLToPath(new URL('../../../services/hbu/public/', import.meta.url)),
  });
  await listen(server);
  t.onTestFinished(() => server.close());
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const valid = await fetch(`${baseUrl}/${academicAgent.token}/ingest`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: '河北大学统一身份认证验证码 123456' }),
  });
  assert.equal(valid.status, 200);
  assert.deepEqual(messages, ['河北大学统一身份认证验证码 123456']);

  const invalid = await fetch(`${baseUrl}/${'0'.repeat(48)}/ingest`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: '河北大学统一身份认证验证码 654321' }),
  });
  assert.equal(invalid.status, 422);
  assert.deepEqual(messages, ['河北大学统一身份认证验证码 123456']);
});

test('the existing management page can explicitly resume paused WebVPN login', async t => {
  const agent = new WebVpnAgent({
    client: {
      async clearCookies() {},
      async login() { return { success: false, error: 'NEED_TWO_STEP', phone: '13800138000' }; },
    },
    notifier: { subscriptions: [], async notify() {} },
    credentials: { username: 'student', password: 'secret' },
  });
  agent.phase = 'verification_required';
  agent.message = '验证已超时，自动重试已暂停';
  const controller = fakeWebVpnController(agent);
  controller.restartLogin = () => agent.restartLogin();
  const server = createAgentServer({
    webVpnController: controller,
    academicAgent: fakeAcademicAgent(),
    notifier: { publicKey: '', subscriptions: [] },
    publicDirectory: fileURLToPath(new URL('../../../services/hbu/public/', import.meta.url)),
  });
  await listen(server);
  t.onTestFinished(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  const status = await (await fetch(`${origin}/api/status`)).json();
  assert.match(await (await fetch(origin)).text(), /id="webvpn-login"/);
  const response = await fetch(`${origin}/api/webvpn/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, 'x-csrf-token': status.csrfToken },
    body: '{}',
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status.challenge.type, 'sms');
});

function fakeAcademicAgent(overrides = {}) {
  const token = 'a'.repeat(48);
  return {
    token,
    publicStatus() { return { phase: 'idle', message: 'idle' }; },
    canIngestSmsMessage() { return false; },
    matchesCallbackToken(value) { return value === token; },
    callbackUrl() { return `https://km6.example/${token}/ingest`; },
    async startLogin() {},
    async check() {},
    async ingestSmsMessage() {},
    ...overrides,
  };
}

function fakeWebVpnController(agent) {
  return {
    get phase() { return agent.phase; },
    get challenge() { return agent.challenge; },
    get slider() { return agent.slider; },
    get client() { return agent.client; },
    publicStatus() { return agent.publicStatus(); },
    canIngestSmsMessage() { return false; },
    submitCaptcha(code) { return agent.submitCaptcha(code); },
    beginSmsChallenge() { return agent.beginSmsChallenge(); },
    submitSmsSlider(payload) { return agent.submitSmsSlider(payload); },
    submitSecondFactor(code) { return agent.submitSecondFactor(code); },
    confirmExistingLogin() { return agent.confirmExistingLogin(); },
  };
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
}
