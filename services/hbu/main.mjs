import { AcademicCoordinator } from './academic-coordinator.mjs';
import { SharedAcademicSession } from './shared-academic.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HbuClient } from './hbu-client.mjs';
import { WebVpnAgent } from './agent.mjs';
import { CasAcademicAgent, CasAcademicUnavailableError } from './cas-agent.mjs';
import { EncryptedCasSessionStore } from './cas-session-store.mjs';
import { CasArithmeticCaptchaSolver } from './captcha-solver.mjs';
import { createBrokerServer } from './broker.mjs';
import { createGatewayServer } from './gateway.mjs';
import { PushNotifier } from './push.mjs';
import { EncryptedSessionStore } from './session-store.mjs';
import { createAgentServer } from './server.mjs';
import { PrimaryWebVpnController } from './primary-controller.mjs';
import { solveSmsSlider } from './slider-solver.mjs';

const sourceDirectory = path.dirname(fileURLToPath(import.meta.url));
const publicDirectory = path.resolve(sourceDirectory, './public');
const credentialDirectory = process.env.CREDENTIALS_DIRECTORY;
const stateDirectory = process.env.STATE_DIRECTORY;
const listenHost = process.env.LISTEN_HOST ?? '127.0.0.1';
const listenPort = Number(process.env.LISTEN_PORT ?? '8787');
const brokerListenHost = process.env.BROKER_LISTEN_HOST ?? '127.0.0.1';
const brokerListenPort = Number(process.env.BROKER_LISTEN_PORT ?? '8789');
const tailnetHost = process.env.TAILNET_HOST ?? 'km6.tailc5664b.ts.net';
const gatewayListenHost = process.env.GATEWAY_LISTEN_HOST ?? '127.0.0.1';
const gatewayListenPort = Number(process.env.GATEWAY_LISTEN_PORT ?? '8790');
const gatewayPublicOrigin = process.env.GATEWAY_PUBLIC_ORIGIN ?? `https://${tailnetHost}:8443`;
const studentAffairsGatewayListenHost = process.env.STUDENT_AFFAIRS_GATEWAY_LISTEN_HOST ?? '127.0.0.1';
const studentAffairsGatewayListenPort = Number(process.env.STUDENT_AFFAIRS_GATEWAY_LISTEN_PORT ?? '8791');
const studentAffairsGatewayPublicOrigin = process.env.STUDENT_AFFAIRS_GATEWAY_PUBLIC_ORIGIN ?? `https://${tailnetHost}:8444`;
const casCallbackPublicOrigin = process.env.CAS_CALLBACK_PUBLIC_ORIGIN ?? `https://${tailnetHost}:10000`;

if (!credentialDirectory || !stateDirectory) {
  throw new Error('CREDENTIALS_DIRECTORY and STATE_DIRECTORY are required');
}

const credentials = JSON.parse(await fs.readFile(path.join(credentialDirectory, 'hbu-webvpn'), 'utf8'));
const casCredentials = JSON.parse(await fs.readFile(path.join(credentialDirectory, 'hbu-cas'), 'utf8'));
if (typeof credentials.username !== 'string' || credentials.username.length === 0) {
  throw new Error('HBU credential does not contain a username');
}
if (typeof credentials.password !== 'string' || credentials.password.length === 0) {
  throw new Error('HBU credential does not contain a password');
}

const sessionEncryptionKey = await fs.readFile(path.join(credentialDirectory, 'hbu-session-key'));
const sessionStore = new EncryptedSessionStore({
  stateDirectory,
  key: sessionEncryptionKey,
  username: credentials.username,
});

const notifier = new PushNotifier({
  stateDirectory,
  subject: `https://${tailnetHost}`,
});
await notifier.initialize();

const client = new HbuClient({
  initialCookies: await sessionStore.load(),
  onCookiesChanged: (cookies) => sessionStore.save(cookies),
});
const agent = new WebVpnAgent({ client, notifier, credentials, smsSliderSolver: solveSmsSlider });
agent.on('change', (status) => console.log(`[webvpn] phase=${status.phase}${status.challenge ? ` challenge=${status.challenge.type}` : ''}`));
agent.on('warning', (error) => console.error(`[warning] ${error.message}`));
agent.on('recovery', (event) => console.log(`[recovery] stage=${event.stage}${event.challenge ? ` challenge=${event.challenge}` : ''}${event.message ? ` message=${event.message}` : ''}`));

const sharedAcademic = new SharedAcademicSession(agent);
const coordinator = new AcademicCoordinator({
  prepare: (studentId, cookies) => sharedAcademic.prepare(studentId, cookies),
  verify: studentId => sharedAcademic.verify(studentId),
});
agent.coordinator = coordinator;
const webVpnController = new PrimaryWebVpnController(agent);

const academicAgent = new CasAcademicAgent({
  webVpnAgent: agent,
  coordinator,
  captchaSolver: new CasArithmeticCaptchaSolver(),
  sessionStore: new EncryptedCasSessionStore({
    stateDirectory,
    key: sessionEncryptionKey,
    mobile: casCredentials.mobile,
  }),
  expectedStudentId: credentials.username,
  mobile: casCredentials.mobile,
  callbackToken: casCredentials.callbackToken,
  callbackPublicOrigin: casCallbackPublicOrigin,
});
academicAgent.on('change', (status) => console.log(`[cas] phase=${status.phase}`));

const server = createAgentServer({
  webVpnController,
  academicAgent,
  notifier,
  publicDirectory,
});
const brokerServer = createBrokerServer({
  agent,
  academicAgent,
  coordinator,
  token: await fs.readFile(path.join(credentialDirectory, 'hbu-webvpn-broker')),
  onError: (error) => console.error(`[broker] ${error.detail ?? error.message}`),
});
const gatewayServer = createGatewayServer({
  agent,
  entrySession: {
    run: operation => coordinator.exclusive(async () => {
      await academicAgent.prepareBrowserSession();
      const result = await operation();
      const upstream = result.response;
      const bytes = await upstream.arrayBuffer();
      result.response = new Response([204,205,304].includes(upstream.status) ? null : bytes, { status: upstream.status, headers: upstream.headers });
      await sharedAcademic.verify(credentials.username);
      return result;
    }),
    prepare: () => academicAgent.prepareBrowserSession(),
    isUnavailable: (error) => error instanceof CasAcademicUnavailableError,
    recoveryUrl: (gatewayOrigin) => managementReturnUrl(gatewayOrigin, '/', 'academicReturn'),
  },
  publicOrigin: gatewayPublicOrigin,
  onError: (error) => console.error(`[gateway] ${error.detail ?? error.message}`),
});
const studentAffairsGatewayServer = createGatewayServer({
  agent,
  publicOrigin: studentAffairsGatewayPublicOrigin,
  target: 'https://xsfwpt.hbu.cn/HbuXG/Sys/MyUserLogin.aspx',
  allowedTargets: ['https://xsfwpt.hbu.cn'],
  onError: (error) => console.error(`[student-affairs-gateway] ${error.detail ?? error.message}`),
});
await Promise.all([
  listen(server, listenPort, listenHost),
  listen(brokerServer, brokerListenPort, brokerListenHost),
  listen(gatewayServer, gatewayListenPort, gatewayListenHost),
  listen(studentAffairsGatewayServer, studentAffairsGatewayListenPort, studentAffairsGatewayListenHost),
]);
console.log(`HBU WebVPN agent listening on ${listenHost}:${listenPort}`);
console.log(`HBU WebVPN broker listening on ${brokerListenHost}:${brokerListenPort}`);
console.log(`HBU academic gateway listening on ${gatewayListenHost}:${gatewayListenPort}`);
console.log(`HBU student affairs gateway listening on ${studentAffairsGatewayListenHost}:${studentAffairsGatewayListenPort}`);

coordinator.exclusive(() => agent.start())
  .then(() => {
    if (agent.phase === 'connected') return academicAgent.initialize();
    academicAgent.setState('idle', '按用户 CAS 会话按需建立');
  })
  .catch((error) => {
    if (agent.phase === 'challenge') academicAgent.fail(error);
    else if (agent.phase !== 'connected' && agent.phase !== 'idle') agent.fail(error);
    else academicAgent.fail(error);
  });

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    webVpnController.stop();
    Promise.all([
      close(server),
      close(brokerServer),
      close(gatewayServer),
      close(studentAffairsGatewayServer),
    ]).then(() => process.exit(0));
  });
}

function listen(target, port, host) {
  return new Promise((resolve, reject) => {
    target.once('error', reject);
    target.listen(port, host, () => {
      target.off('error', reject);
      resolve();
    });
  });
}

function managementReturnUrl(gatewayOrigin, pathname, parameter) {
  const url = new URL(pathname, gatewayOrigin);
  url.port = '';
  url.searchParams.set(parameter, gatewayOrigin.href);
  return url;
}

function close(target) {
  return new Promise((resolve) => target.close(resolve));
}
