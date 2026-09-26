import './hbu-jw-fixture.js';
import { describe, expect, it, vi } from 'vitest';
import { HbuJwCasPool } from '../src/plugins/hbu-jw/cas-pool.js';
import { createService, extractToken, identity } from './hbu-jw-fixture.js';

describe('hbu-jw CAS pool', () => {
  it('serializes the same owner while allowing different owners to proceed', async () => {
    const pool = new HbuJwCasPool();
    const events: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const first = pool.runExclusive('owner-a', async () => {
      events.push('first:start');
      await firstGate;
      events.push('first:end');
    });
    const second = pool.runExclusive('owner-a', async () => {
      events.push('second:start');
      events.push('second:end');
    });
    const other = pool.runExclusive('owner-b', async () => {
      events.push('other:start');
      events.push('other:end');
    });

    await vi.waitFor(() => expect(events).toEqual(['first:start', 'other:start', 'other:end']));
    releaseFirst();
    await Promise.all([first, second, other]);
    expect(events).toEqual(['first:start', 'other:start', 'other:end', 'first:end', 'second:start', 'second:end']);
  });

  it('reuses independent owner CAS sessions without a shared owner slot', async () => {
    const { service, login, database } = createService();
    const firstIdentity = identity();
    const secondIdentity = identity({ ownerKey: 'onebot:2', qqUserId: '2' });
    for (const [owner, username, password] of [
      [firstIdentity, 'student-1', 'password-1'],
      [secondIdentity, 'student-2', 'password-2'],
    ] as const) {
      const started = await service.startBinding(owner);
      const submitted = await service.submitCredentials({
        token: extractToken(started.link),
        username,
        password,
        persistCredentialConsent: true,
      });
      await service.confirmBinding(owner, submitted.confirmCode);
    }
    login.mockClear();

    const first = await service.ensureAuthenticated(firstIdentity);
    const repeated = await service.ensureAuthenticated(firstIdentity);
    const second = await service.ensureAuthenticated(secondIdentity);

    expect(first).toEqual(repeated);
    expect(second).toMatchObject({ kind: 'authenticated', credentialVersion: 1 });
    expect(login).not.toHaveBeenCalled();
    expect(database.tables.get('hbu_jw_session')).toHaveLength(2);
  });
});
