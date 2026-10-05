import { expect } from 'vitest';
import { CampusAuthService } from '../../../src/plugins/campus-auth-core/service.js';
import { CampusAuthStore } from '../../../src/plugins/campus-auth-core/store.js';
import { CAMPUS_AUTH_PROVIDER_SECOND_CLASS, CAMPUS_AUTH_PROVIDER_ZYH, type CampusAuthMethod, type CampusAuthProvider, type CampusOwnerIdentity } from '../../../src/plugins/campus-auth-core/types.js';
import { createDatabase } from '../../support/database-stub.js';

export function createAuthService(maxBindingAttempts = 5) {
  const database = createDatabase();
  let now = 1_000;
  const service = new CampusAuthService(
    new CampusAuthStore(database as never),
    { id: 'fixture-kek', key: Buffer.alloc(32, 7) },
    {
      publicBaseUrl: 'https://bind.example',
      bindPagePath: '/campus/bind',
      bindTokenTtlMs: 600_000,
      actionPagePath: '/campus/action',
      actionTokenTtlMs: 300_000,
      maxBindingAttempts,
    },
    () => now,
  );
  return { service, database, advance: (ms: number) => { now += ms; } };
}

export function provider(id: typeof CAMPUS_AUTH_PROVIDER_ZYH | typeof CAMPUS_AUTH_PROVIDER_SECOND_CLASS, methods: CampusAuthMethod[]): CampusAuthProvider {
  return {
    id,
    label: id,
    confirmCommandPrefix: id === CAMPUS_AUTH_PROVIDER_ZYH ? '志愿汇确认' : '二课确认',
    getBindingMethods: async () => methods.map((method) => ({ id: method, label: method, description: method, fields: [] })),
    authenticate: async (input) => ({
      method: input.method,
      sessionPayload: { token: `${input.method}-session-token` },
      credentialPayload: input.method === 'managed_credentials' ? { username: 'fixture-user', password: 'fixture-password' } : undefined,
      sourceProviderId: null,
      accountLabel: 'fixture-account',
    }),
  };
}

export async function bind(service: CampusAuthService, identity: CampusOwnerIdentity, providerId: typeof CAMPUS_AUTH_PROVIDER_ZYH | typeof CAMPUS_AUTH_PROVIDER_SECOND_CLASS, method: CampusAuthMethod) {
  const started = await service.startBinding(identity, providerId);
  const token = new URL(started.link).searchParams.get('token')!;
  await service.submitBinding(token, method, {});
  const page = await service.resolveBindPage(token);
  expect(page.state).toBe('verified');
  const confirmed = await service.confirmBinding(identity, providerId, page.confirmCode!);
  return { token, confirmed };
}
