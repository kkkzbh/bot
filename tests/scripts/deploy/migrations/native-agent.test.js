import { expect, it } from 'vitest';
import { migrateNativeAgent } from '../../../../scripts/deploy/migrations/migrate-native-agent.mjs';

it('migrates the retired backend once while preserving native remote configuration', () => {
  const before = { version: 4, computer: { defaultProvider: 'podman', podman: { enabled: true, commandTimeoutMs: 10000 }, e2b: { enabled: false, apiKey: 'test' } }, skills: { dirs: ['/skills'] } };
  const next = migrateNativeAgent(before);
  expect(next.computer.defaultProvider).toBe('open-terminal');
  expect(next.computer.local.enabled).toBe(false);
  expect(next.computer.openTerminal).toEqual({
    enabled: true, baseUrl: 'http://127.0.0.1:18890',
    apiKey: 'env:OPEN_TERMINAL_API_KEY', deploymentMode: 'docker', userIsolation: false,
  });
  expect(next.computer.podman).toBeUndefined();
  expect(next.skills).toEqual(before.skills);
  expect(next.computer.e2b).toEqual(before.computer.e2b);
  expect(migrateNativeAgent(next)).toBe(next);
  expect(before.computer.defaultProvider).toBe('podman');
});

it('keeps an existing remote backend and does not enable a previously disabled workspace', () => {
  const remote = { enabled: true, baseUrl: 'https://terminal.example.test', apiKey: 'env:REMOTE_KEY', deploymentMode: 'docker', userIsolation: true };
  const existing = { computer: { defaultProvider: 'e2b', podman: { enabled: false }, openTerminal: remote } };
  const migrated = migrateNativeAgent(existing);
  expect(migrated.computer.defaultProvider).toBe('e2b');
  expect(migrated.computer.openTerminal).toEqual(remote);
  const disabled = migrateNativeAgent({ computer: { defaultProvider: 'podman', podman: { enabled: false } } });
  expect(disabled.computer.openTerminal.enabled).toBe(false);
});
