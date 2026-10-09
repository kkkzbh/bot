import { test } from 'vitest';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { SmsStore, createSmsServer, deliverWebVpnSms } from '../../../services/hbu/sms-hub.mjs';
import { syncOnce } from '../../../services/hbu/sms-sync.mjs';
import { WebVpnAgent } from '../../../services/hbu/agent.mjs';
import { PrimaryWebVpnController } from '../../../services/hbu/primary-controller.mjs';
import { createAgentServer } from '../../../services/hbu/server.mjs';

test('public ingress persists before acknowledgment, deduplicates retries and never exposes reads', async t => {
  await fs.mkdir(path.join(process.cwd(), '.runtime/tmp'), { recursive: true });
  const dir = await fs.mkdtemp(path.join(process.cwd(), '.runtime/tmp', 'sms-hub-test-'));
  const filename = path.join(dir, 'sms.db');
  let store = new SmsStore(filename);
  const token = 'a'.repeat(64);
  const server = createSmsServer({ store, token, mode: 'ingest' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.onTestFinished(async () => { await new Promise(resolve => server.close(resolve)); store.close(); await fs.rm(dir, { recursive: true }); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const send = (body, key = token) => fetch(`${url}/ingest?token=${key}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  assert.equal((await send({ text: '测试短信' }, 'wrong')).status, 403);
  assert.equal((await send({ text: {} })).status, 400);
  const first = await (await send({ text: '测试短信' })).json();
  const second = await (await send({ text: '测试短信' })).json();
  assert.equal(first.id, second.id);
  assert.equal(second.duplicate, true);
  assert.equal((await fetch(`${url}/messages?token=${token}`)).status, 404);
  store.close(); store = new SmsStore(filename);
  assert.equal(store.list().length, 1);
  assert.equal(store.list()[0].text, '测试短信');
});

test('private reads require their own key and resume from a cursor', async t => {
  const store = new SmsStore(':memory:');
  const token = 'r'.repeat(64);
  store.ingest({ text: 'first' }); store.ingest({ text: 'second' });
  const server = createSmsServer({ store, token, mode: 'read' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.onTestFinished(async () => { await new Promise(resolve => server.close(resolve)); store.close(); });
  const url = `http://127.0.0.1:${server.address().port}/messages?after=1`;
  assert.equal((await fetch(url)).status, 403);
  const body = await (await fetch(url, { headers: { authorization: `Bearer ${token}` } })).json();
  assert.deepEqual(body.messages.map(m => m.text), ['second']);
});

test('held reads answer as soon as a new message is stored and time out empty otherwise', async t => {
  const store = new SmsStore(':memory:');
  const token = 'r'.repeat(64);
  store.ingest({ text: 'first' });
  const server = createSmsServer({ store, token, mode: 'read' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.onTestFinished(async () => { await new Promise(resolve => server.close(resolve)); store.close(); });
  const read = query => fetch(`http://127.0.0.1:${server.address().port}/messages?${query}`,
    { headers: { authorization: `Bearer ${token}` } });
  assert.equal((await read('after=1&wait=-5')).status, 400);
  let started = Date.now();
  assert.deepEqual((await (await read('after=0&wait=20000')).json()).messages.map(m => m.text), ['first']);
  assert.ok(Date.now() - started < 1000);
  started = Date.now();
  assert.deepEqual((await (await read('after=1&wait=200')).json()).messages, []);
  assert.ok(Date.now() - started >= 190);
  const held = read('after=1&wait=20000');
  setTimeout(() => store.ingest({ text: 'second' }), 150);
  started = Date.now();
  assert.deepEqual((await (await held).json()).messages.map(m => m.text), ['second']);
  assert.ok(Date.now() - started < 1000);
  assert.equal(store.waiters.size, 0);
});

test('only a fresh WebVPN message reaches the matching pending challenge, with bounded retries', async () => {
  const store = new SmsStore(':memory:');
  const now = 900000;
  const challenge = { type: 'sms_code', id: 'challenge-1', requestedAt: now - 1000, createdAt: now + 5000 };
  store.ingest({ text: 'WEBVPN验证码 111111' }, now - 90000);
  store.ingest({ text: '智慧校园统一身份认证验证码 222222' }, now);
  let calls = 0;
  const request = async (url, options) => {
    if (url.endsWith('/api/status')) return Response.json({ phase: 'challenge', challenge });
    calls++;
    assert.equal(JSON.parse(options.body).message, 'WEBVPN验证码 333333');
    return new Response('{}', { status: 500 });
  };
  const run = () => deliverWebVpnSms({ store, request, now, agentOrigin: 'http://agent', callbackUrl: 'http://callback' });
  await run(); assert.equal(calls, 0);
  store.ingest({ text: 'WEBVPN验证码 333333' }, now);
  for (let i = 0; i < 5; i++) await run();
  assert.equal(calls, 3);
  store.close();
});

test('desktop sync advances only after local acceptance and preserves original receipt time', async () => {
  const state = { after: 0 };
  let fail = true;
  const request = async (url, options) => {
    if (url.startsWith('https://')) {
      assert.match(url, /[?&]wait=\d+/);
      return Response.json({ messages: [{ id: 7, text: '测试', sender: null, receivedAtMs: 123 }] });
    }
    assert.equal(JSON.parse(options.body).receivedAtMs, 123);
    return new Response('', { status: fail ? 503 : 200 });
  };
  const config = { readUrl: 'https://private/messages', readToken: 'test', localIngestUrl: 'http://local' };
  let saved = 0;
  const run = () => syncOnce({ config, state, request, save: async () => { saved++; } });
  await assert.rejects(run(), { code: 'HTTP_503' });
  assert.equal(state.after, 0);
  fail = false; await run();
  assert.equal(state.after, 7); assert.equal(saved, 1);
});

test('the HBU WebVPN template completes the active login through the existing callback', async t => {
  const now = 900000;
  const store = new SmsStore(':memory:');
  let authenticated = false;
  let sent = 0;
  let submitted = 0;
  const notifier = { publicKey: '', subscriptions: [], async notify() {} };
  const agent = new WebVpnAgent({
    client: {
      async checkSession() { return authenticated; },
      async checkResourceSession() { return authenticated; },
      async clearCookies() {},
      async login() { return { success: false, error: 'NEED_TWO_STEP', phone: '13800138000' }; },
      async loadSmsSlider() { return {}; },
      async verifySmsSlider() { return { success: true }; },
      async sendSms() { sent++; return { success: true }; },
      async submitSecondFactor(code) {
        submitted++;
        assert.equal(code, '333333');
        authenticated = true;
        return { success: true };
      },
    },
    notifier,
    credentials: { username: 'student', password: 'secret' },
    maintainSession: false,
    now: () => now,
    smsSliderSolver: async () => ({ width: 100, elapsedMs: 500, locations: [{ x: 0, y: 0 }, { x: 100, y: 0 }] }),
  });
  await agent.start();
  const token = 'a'.repeat(48);
  const server = createAgentServer({
    webVpnController: new PrimaryWebVpnController(agent),
    academicAgent: { publicStatus: () => ({ phase: 'idle' }), matchesCallbackToken: value => value === token },
    notifier,
    publicDirectory: new URL('../../../services/hbu/public/', import.meta.url).pathname,
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.onTestFinished(async () => { await new Promise(resolve => server.close(resolve)); store.close(); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  store.ingest({ text: '【河北大学】验证码：111111，请勿泄露给他人。' }, now - 1000);
  store.ingest({ text: '【河北大学】来自智慧校园:统一身份认证验证码 222222' }, now);
  const message = store.ingest({ text: '【河北大学】验证码：333333，请勿泄露给他人。' }, now);
  const deliver = () => deliverWebVpnSms({ store, now, agentOrigin: origin, callbackUrl: `${origin}/${token}/ingest` });
  await deliver();
  await deliver();
  await agent.ensureSession();
  assert.equal(agent.phase, 'connected');
  assert.equal(sent, 1);
  assert.equal(submitted, 1);
  assert.equal(store.db.prepare('SELECT deliveredAtMs FROM messages WHERE id=?').get(message.id).deliveredAtMs, now);
});
