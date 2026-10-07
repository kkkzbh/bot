import { WebSocket, WebSocketServer } from 'ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, request, type Server } from 'node:http';
import { ApplicationControl, applicationStatus } from '../../src/control/application.js';
import { createControlServer } from '../../src/control/http.js';
import { AdminAccessPolicy } from '../../src/shared/internal-access-policy.js';
import { AdminRuntimeManager, parseSystemdShowOutput } from '../../src/plugins/admin-api/server.js';
import type { BotServiceUnit } from '../../src/types/admin.js';

function fetchHttp(url: string, options: { headers?: Record<string, string>; method?: string; body?: string } = {}) {
  return new Promise<{ status: number; text: () => Promise<string>; json: () => Promise<any> }>((resolve, reject) => {
    const req = request(url, options, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk.toString(); });
      res.on('end', () => resolve({ status: res.statusCode!, text: async () => body, json: async () => JSON.parse(body) }));
    });
    req.on('error', reject);
    req.end(options.body);
  });
}

const units: BotServiceUnit[] = ['qqbot.target', 'qqbot-pmhq.service', 'qqbot-llbot.service', 'qqbot-koishi.service', 'cloudflared-qqbot-hbu-jw.service', 'cloudflared-qqbot-genshin.service', 'cloudflared-qqbot-nte.service'];
function statuses(active: boolean) {
  return units.map((unit) => parseSystemdShowOutput(`LoadState=loaded\nActiveState=${active ? 'active' : 'inactive'}\nSubState=${active ? 'running' : 'dead'}\nUnitFileState=enabled\nResult=success`, unit));
}
const servers: Server[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve, reject) => { server.closeAllConnections(); server.close((err) => err ? reject(err) : resolve()); })));
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('QQBot application lifecycle', () => {
  it('reports an active target with a stopped worker as degraded', () => {
    const components = statuses(true);
    components[3] = statuses(false)[3];
    expect(applicationStatus(components)).toMatchObject({ name: 'QQBot', runtimeState: 'degraded', canStart: true });
    expect(applicationStatus(statuses(false))).toMatchObject({ runtimeState: 'stopped', canStop: false, canStart: true });
  });

  it('stops the login process with the application and retains it on ordinary restart', async () => {
    const execFile = vi.fn().mockResolvedValue({ stdout: '', stderr: '' });
    const manager = new AdminRuntimeManager({ execFile });
    vi.spyOn(manager, 'getServiceStatuses').mockResolvedValueOnce(statuses(false)).mockResolvedValue(statuses(true));
    const control = new ApplicationControl(manager);
    await control.run('stop');
    expect(execFile.mock.calls[0][1]).toEqual(['-n', '/usr/bin/systemctl', 'stop', 'qqbot.target', 'qqbot-pmhq.service']);
    await control.run('restart');
    expect(execFile.mock.calls[1][1]).toEqual(['-n', '/usr/bin/systemctl', 'restart', 'qqbot.target']);
    await control.run('start');
    expect(execFile.mock.calls[2][1]).toEqual(['-n', '/usr/bin/systemctl', 'start', 'qqbot.target', 'qqbot-pmhq.service']);
  });

  it('rejects overlapping lifecycle operations', async () => {
    let complete!: () => void;
    const manager = new AdminRuntimeManager({ execFile: () => new Promise((resolve) => { complete = () => resolve({ stdout: '', stderr: '' }); }) });
    vi.spyOn(manager, 'getServiceStatuses').mockResolvedValue(statuses(true));
    const control = new ApplicationControl(manager);
    const first = control.run('start');
    await expect(control.run('stop')).rejects.toMatchObject({ status: 409 });
    complete();
    await first;
  });

  it('serves management and starts the application while its runtime is offline; rejects public hosts and cross-origin mutations', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'qqbot-control-')); dirs.push(dir);
    await writeFile(join(dir, 'index.html'), '<title>QQBot</title>');
    const run = vi.fn().mockResolvedValue(applicationStatus(statuses(true)));
    const server = createControlServer({
      application: { status: async () => applicationStatus(statuses(false)), run, logs: async () => ({ entries: [], oldestCursor: null, newestCursor: null, hasOlder: false, hasNewer: false, retainedBytes: 0, retentionLimitBytes: 0 }) },
      accessPolicy: new AdminAccessPolicy(['http://127.0.0.1:5140']), upstreamPort: 1,
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as { port: number };
    const base = `http://127.0.0.1:${address.port}`;
    const headers = { host: '127.0.0.1:5140' };
    const entry = await fetchHttp(base + '/', { headers });
    expect(entry.status).toBe(302);
    expect(await (await fetchHttp(base + '/api/admin/v1/application', { headers })).json()).toMatchObject({ runtimeState: 'stopped' });
    expect((await fetchHttp(base + '/api/admin/v1/application', { headers: { host: 'jw.example.com' } })).status).toBe(421);
    const mutation = { method: 'POST', body: '{"action":"start"}' };
    expect((await fetchHttp(base + '/api/admin/v1/application/action', { ...mutation, headers: { ...headers, origin: 'https://evil.example' } })).status).toBe(403);
    expect(run).not.toHaveBeenCalled();
    expect((await fetchHttp(base + '/api/admin/v1/application/action', { ...mutation, headers: { ...headers, origin: 'http://127.0.0.1:5140' } })).status).toBe(200);
    expect(run).toHaveBeenCalledWith('start');
    expect((await fetchHttp(base + '/api/admin/v1/logs', { headers })).status).toBe(200);
    expect((await fetchHttp(base + '/api/admin/v1/overview', { headers })).status).toBe(503);
  });
  it('preserves the public request host and authenticates Console WebSocket connections', async () => {
    const upstream = createServer((req, res) => { res.end(JSON.stringify({ host: req.headers.host, path: req.url })); });
    const websocket = new WebSocketServer({ server: upstream });
    websocket.on('connection', (peer) => { peer.on('message', (message) => peer.send(message)); });
    servers.push(upstream);
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const server = createControlServer({
      application: { status: async () => applicationStatus(statuses(true)), run: vi.fn(), logs: vi.fn() },
      accessPolicy: new AdminAccessPolicy(['https://admin.example.com']),
      upstreamPort: (upstream.address() as { port: number }).port,
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const response = await fetchHttp(`http://127.0.0.1:${port}/campus/bind?token=example`, { headers: { host: 'jw.example.com' } });
    expect(await response.json()).toEqual({ host: 'jw.example.com', path: '/campus/bind?token=example' });
    const rejected = new WebSocket(`ws://127.0.0.1:${port}/koishi-console/status`, { headers: { host: 'jw.example.com' } });
    await new Promise<void>((resolve, reject) => { rejected.on('error', () => resolve()); rejected.on('open', () => { rejected.terminate(); reject(new Error('public websocket was accepted')); }); });
    const crossOrigin = new WebSocket(`ws://127.0.0.1:${port}/koishi-console/status`, { headers: { host: 'admin.example.com', origin: 'https://evil.example', 'tailscale-user-login': 'operator@example.com' } });
    await new Promise<void>((resolve, reject) => { crossOrigin.on('error', () => resolve()); crossOrigin.on('open', () => { crossOrigin.terminate(); reject(new Error('cross-origin websocket was accepted')); }); });
    const client = new WebSocket(`ws://127.0.0.1:${port}/koishi-console/status`, { headers: { host: 'admin.example.com', origin: 'https://admin.example.com', 'tailscale-user-login': 'operator@example.com' } });
    await new Promise<void>((resolve, reject) => { client.on('open', resolve); client.on('error', reject); });
    const echoed = new Promise<string>((resolve) => client.once('message', (message) => resolve(message.toString())));
    client.send('console-ready');
    expect(await echoed).toBe('console-ready');
    const closed = new Promise<void>((resolve) => client.once('close', () => resolve()));
    client.close();
    await closed;
    await new Promise<void>((resolve) => websocket.close(() => resolve()));
  });

});
