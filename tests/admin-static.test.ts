import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { createAdminStaticHandler } from '../src/control/static.js';
import { AdminAccessPolicy } from '../src/plugins/shared/internal-access-policy.js';
const dirs: string[] = [];
function createTempDir() { const dir = mkdtempSync(join(tmpdir(), 'qqbot-static-')); dirs.push(dir); return dir; }
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function createKoaCtx(options: {
  body?: unknown;
  host?: string;
  origin?: string;
  authorization?: string;
  tailscaleLogin?: string | null;
  remoteAddress?: string;
  params?: Record<string,string>;
  query?: Record<string,string>;
  path?: string;
  method?: string;
} = {}) {
  return {
    status: 404,
    body: undefined as unknown,
    type: '',
    path: options.path ?? '/',
    method: options.method ?? 'GET',
    host: options.host ?? 'admin.example.com',
    params: options.params ?? {},
    query: options.query ?? {},
    req: { socket: { remoteAddress: options.remoteAddress ?? '127.0.0.1' } },
    request: { body: options.body },
    set: vi.fn(),
    get: vi.fn((name: string) => {
      if (name.toLowerCase() === 'origin') return options.origin ?? '';
      if (name.toLowerCase() === 'host') return options.host ?? 'admin.example.com';
      if (name.toLowerCase() === 'authorization') return options.authorization ?? '';
      if (name.toLowerCase() === 'tailscale-user-login') {
        return options.tailscaleLogin === null ? '' : options.tailscaleLogin ?? 'operator@example.com';
      }
      return '';
    }),
  };
}

describe('management assets', () => {
  it('serves root and nested SPA routes from the management asset handler', async () => {
    const dir = createTempDir();
    mkdirSync(join(dir, 'dist/admin-web'), { recursive: true });
    writeFileSync(join(dir, 'dist/admin-web/index.html'), '<div id="app"></div>\n', 'utf8');
    const serve = createAdminStaticHandler({ assetDir: join(dir, 'dist/admin-web'), accessPolicy: new AdminAccessPolicy(['https://admin.example.com']), logger: { warn: vi.fn() } });

    for (const path of ['/', '/extensions/campus/auth']) {
      const request = createKoaCtx({ path });
      await serve(request);
      expect(request.status).toBe(200);
      expect(request.type).toBe('text/html; charset=utf-8');
      await (request.body as import('node:stream').Readable).toArray();
    }


  });

  it('serves installable PWA resources with their public cache contracts', async () => {
    const dir = createTempDir();
    const assetDir = join(dir, 'dist/admin-web');
    mkdirSync(join(assetDir, 'assets'), { recursive: true });
    writeFileSync(join(assetDir, 'index.html'), '<div id="app"></div>\n', 'utf8');
    writeFileSync(join(assetDir, 'manifest.webmanifest'), '{"display":"standalone"}\n', 'utf8');
    writeFileSync(join(assetDir, 'icon-180.png'), 'png', 'utf8');
    writeFileSync(join(assetDir, 'assets/app.js'), 'export {}\n', 'utf8');
    const serve = createAdminStaticHandler({ assetDir: join(dir, 'dist/admin-web'), accessPolicy: new AdminAccessPolicy(['https://admin.example.com']), logger: { warn: vi.fn() } });

    const unauthenticatedManifest = createKoaCtx({
      path: '/manifest.webmanifest',
      tailscaleLogin: null,
    });
    await serve(unauthenticatedManifest);
    expect(unauthenticatedManifest.status).toBe(401);
    expect(unauthenticatedManifest.body).toMatchObject({
      error: { code: 'unauthorized' },
    });

    const manifest = createKoaCtx({ path: '/manifest.webmanifest' });
    await serve(manifest);
    expect(manifest.status).toBe(200);
    expect(manifest.type).toBe('application/manifest+json; charset=utf-8');
    expect(manifest.set).toHaveBeenCalledWith('cache-control', 'no-cache');
    await (manifest.body as import('node:stream').Readable).toArray();

    const icon = createKoaCtx({ path: '/icon-180.png' });
    await serve(icon);
    expect(icon.status).toBe(200);
    expect(icon.type).toBe('image/png');
    expect(icon.set).toHaveBeenCalledWith('cache-control', 'no-cache');
    await (icon.body as import('node:stream').Readable).toArray();

    const hashedAsset = createKoaCtx({ path: '/assets/app.js' });
    await serve(hashedAsset);
    expect(hashedAsset.status).toBe(200);
    expect(hashedAsset.set).toHaveBeenCalledWith('cache-control', 'public, max-age=31536000, immutable');
    await (hashedAsset.body as import('node:stream').Readable).toArray();
  });

});
