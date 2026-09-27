import './admin-api-fixture.js';
import { describe, expect, it, vi } from 'vitest';
import { createKoaCtx, createRuntime, createTempDir } from './admin-api-fixture.js';

function route(server: ReturnType<typeof createRuntime>['server'], method: 'get' | 'post' | 'delete', path: string) {
  return server[method].mock.calls.find((call: unknown[]) => call[0] === `/api/admin/v1${path}`)?.[1];
}

describe('admin API plugin / memory', () => {
  it('reports the memory service as unavailable when the plugin is not loaded', async () => {
    const { server } = createRuntime(createTempDir());
    const request = createKoaCtx();
    await route(server, 'get', '/memory/overview')(request);
    expect(request.status).toBe(503);
  });

  it('validates user keys, maps missing records to 404 and keeps operation failures specific', async () => {
    const memory = {
      user: vi.fn(async () => null),
      deleteFact: vi.fn(async () => false),
      consolidate: vi.fn(async () => { throw Object.assign(new Error('memory consolidation is already running'), { stage: 'busy' }); }),
      deleteUser: vi.fn(async () => ({ facts: 2, episodes: 1, messages: 5 })),
    };
    const { server } = createRuntime(createTempDir(), { qqbotMemory: memory });

    const invalid = createKoaCtx({ params: { userKey: '../etc' } });
    await route(server, 'get', '/memory/users/:userKey')(invalid);
    expect(invalid.status).toBe(400);
    expect(memory.user).not.toHaveBeenCalled();

    const missing = createKoaCtx({ params: { userKey: 'onebot:200' } });
    await route(server, 'get', '/memory/users/:userKey')(missing);
    expect(missing.status).toBe(404);

    const fact = createKoaCtx({ origin: 'https://admin.example.com', params: { id: '12' }, method: 'DELETE' });
    await route(server, 'delete', '/memory/facts/:id')(fact);
    expect(memory.deleteFact).toHaveBeenCalledWith(12);
    expect(fact.status).toBe(404);

    const user = createKoaCtx({ origin: 'https://admin.example.com', params: { userKey: 'onebot:200' }, method: 'DELETE' });
    await route(server, 'delete', '/memory/users/:userKey')(user);
    expect(user.body).toEqual({ facts: 2, episodes: 1, messages: 5 });

    const busy = createKoaCtx({ origin: 'https://admin.example.com', body: {}, method: 'POST' });
    await route(server, 'post', '/memory/consolidate')(busy);
    expect(busy.status).toBe(409);
    expect(busy.body).toMatchObject({ error: { details: { operation: 'memory_consolidate', stage: 'execute' } } });
  });
});
