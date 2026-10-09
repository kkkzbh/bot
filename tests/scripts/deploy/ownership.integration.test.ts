import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

const keyVariables = [
  'QQBOT_MODEL_CONFIG_KEK_PATH', 'HBU_JW_CREDENTIAL_KEK_PATH', 'CHAOXING_CREDENTIAL_KEK_PATH',
  'CAMPUS_AUTH_CREDENTIAL_KEK_PATH', 'GENSHIN_CREDENTIAL_KEK_PATH',
  'NTE_CREDENTIAL_KEK_PATH',
];
const stateNames = [
  'codex-chatgpt.oauth.json', 'codex-release-metadata.json',
  'github-copilot.oauth.json', 'github-copilot.session.json',
];
const secretNames = ['codex-oauth.bridge-secret', 'github-copilot.bridge-secret'];

function createInstallation() {
  mkdirSync('.runtime/tmp', { recursive: true });
  const root = mkdtempSync(resolve('.runtime/tmp/deploy-ownership-'));
  roots.push(root);
  const data = join(root, 'data');
  const shared = join(root, 'shared');
  const bin = join(root, 'bin');
  const operations = join(root, 'operations.jsonl');
  const auth = join(shared, 'model-auth');
  const keys = Object.fromEntries(keyVariables.map((variable, index) => [variable, join(shared, `key-${index}`)]));
  for (const dir of [data, shared, bin, auth, join(data, 'qqbot-home/containers'), join(data, 'chatluna'), join(shared, 'hbu'), join(data, 'hbu/webvpn'), join(data, 'hbu/sms')]) {
    mkdirSync(dir, { recursive: true });
  }
  const file = (path: string, content = 'synthetic-test-data', mode = 0o644) => {
    writeFileSync(path, content, { mode });
  };
  for (const key of Object.values(keys)) file(key);
  file(join(shared, 'hbu/sms-hub.json'), '{}');
  for (const name of [...stateNames, ...secretNames]) file(join(auth, name));
  file(join(shared, '.env.runtime'), '# runtime overrides\n');
  file(join(shared, 'deployment-manifest.json'), '{}', 0o600);
  file(join(data, 'qqbot-home/containers/volume'), 'container-owned', 0o600);
  const capture = join(bin, 'capture.cjs');
  // Execute real filesystem operations; intercept only privileged account ownership.
  file(capture, `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const command = path.basename(process.argv[1]);
const args = process.argv.slice(2);
fs.appendFileSync(process.env.OWNERSHIP_OPERATIONS, JSON.stringify({ command, args }) + '\\n');
if (command === 'install') {
  const unprivileged = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-o' || args[i] === '-g') i++;
    else unprivileged.push(args[i]);
  }
  execFileSync('/usr/bin/install', unprivileged);
}
`, 0o755);
  for (const command of ['chown', 'chgrp', 'install']) symlinkSync(capture, join(bin, command));
  const run = () => {
    file(join(shared, '.env.server'), Object.entries(keys).map(([key, path]) => `${key}='${path}'`).join('\n'));
    const result = spawnSync('bash', ['-c',
      'set -euo pipefail; source "$1"; prepare_runtime_ownership "$2" "$3" "$4" "$5"',
      'ownership-test', resolve('scripts/deploy/lib/runtime-ownership.sh'), data, shared,
      join(shared, '.env.server'), join(shared, '.env.runtime'),
    ], {
      encoding: 'utf8', timeout: 5000,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, OWNERSHIP_OPERATIONS: operations },
    });
    expect(result.error).toBeUndefined();
    return result;
  };
  const captured = (): Array<{ command: string; args: string[] }> => readFileSync(operations, 'utf8')
    .trim().split('\n').map((line) => JSON.parse(line));
  const mode = (path: string) => statSync(path).mode & 0o7777;
  return { root, data, shared, auth, keys, file, run, captured, mode };
}

describe('runtime ownership installation', () => {
  it('hardens private state after shared access and preserves nested container data ownership', () => {
    const setup = createInstallation();
    const stale = join(setup.auth, `${stateNames[0]}.tmp.interrupted`);
    const unrelated = join(setup.auth, 'unrelated.tmp.file');
    const voiceEnv = join(setup.shared, '.env.voice-tts');
    setup.file(voiceEnv, 'VOICE_TTS_API_KEY=synthetic-secret\n');
    setup.file(stale);
    setup.file(unrelated);
    const result = setup.run();
    expect(result.status, result.stderr).toBe(0);
    expect(setup.mode(setup.shared)).toBe(0o1770);
    expect(setup.mode(join(setup.shared, 'backup'))).toBe(0o700);
    expect(setup.mode(setup.auth)).toBe(0o700);
    expect(setup.mode(join(setup.shared, '.env.runtime'))).toBe(0o600);
    expect(setup.mode(voiceEnv)).toBe(0o600);
    expect(setup.mode(join(setup.shared, 'deployment-manifest.json'))).toBe(0o640);
    for (const key of Object.values(setup.keys)) expect(setup.mode(key)).toBe(0o600);
    for (const name of stateNames) expect(setup.mode(join(setup.auth, name))).toBe(0o600);
    for (const name of secretNames) expect(setup.mode(join(setup.auth, name))).toBe(0o640);
    expect(existsSync(stale)).toBe(false);
    expect(readFileSync(unrelated, 'utf8')).toBe('synthetic-test-data');
    const calls = setup.captured().filter((call) => call.command === 'chown').map((call) => call.args);
    expect(calls).toContainEqual(['root:qqbot', setup.shared]);
    expect(calls).toContainEqual(['qqbot:qqbot', voiceEnv]);
    expect(calls).toContainEqual(['qqbot:qqbot', setup.data, join(setup.data, 'qqbot-home')]);
    expect(calls.filter((args) => args.includes('-R'))).toEqual(expect.arrayContaining([
      ['-R', 'qqbot:qqbot', join(setup.data, 'chatluna')],
      ['-R', 'qqbot:qqbot', join(setup.data, 'hbu')],
      ['-R', 'root:root', join(setup.shared, 'hbu')],
    ]));
    expect(setup.mode(join(setup.shared, 'hbu'))).toBe(0o700);
    expect(setup.mode(join(setup.shared, 'hbu/sms-hub.json'))).toBe(0o600);
    for (const name of ['hbu', 'hbu/webvpn', 'hbu/sms']) expect(setup.mode(join(setup.data, name))).toBe(0o700);
    for (const name of stateNames) expect(calls).toContainEqual(['qqbot:qqbot', join(setup.auth, name)]);
    for (const name of secretNames) expect(calls).toContainEqual(['root:qqbot', join(setup.auth, name)]);
    for (const key of Object.values(setup.keys)) expect(calls).toContainEqual(['qqbot:qqbot', key]);
    expect(readFileSync(join(setup.data, 'qqbot-home/containers/volume'), 'utf8')).toBe('container-owned');
  });

  it('allows optional credentials to be created later while preparing their private parent', () => {
    const setup = createInstallation();
    setup.keys.HBU_JW_CREDENTIAL_KEK_PATH = join(setup.data, 'campus/new.key');
    const result = setup.run();
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(setup.keys.HBU_JW_CREDENTIAL_KEK_PATH)).toBe(false);
    expect(setup.mode(join(setup.data, 'campus'))).toBe(0o700);
  });

  it('fails when the model configuration key is missing', () => {
    const setup = createInstallation();
    rmSync(setup.keys.QQBOT_MODEL_CONFIG_KEK_PATH);
    const result = setup.run();
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('model config KEK is missing');
  });

  it.each(['relative', 'outside', 'unnormalized', 'directory', 'symlink'])(
    'rejects a %s key path without changing the outside file', (kind) => {
      const setup = createInstallation();
      const key = setup.keys.QQBOT_MODEL_CONFIG_KEK_PATH;
      const outside = join(setup.root, 'outside.key');
      setup.file(outside, 'outside-secret', 0o600);
      if (kind === 'relative') setup.keys.QQBOT_MODEL_CONFIG_KEK_PATH = 'relative.key';
      if (kind === 'outside') setup.keys.QQBOT_MODEL_CONFIG_KEK_PATH = outside;
      if (kind === 'unnormalized') setup.keys.QQBOT_MODEL_CONFIG_KEK_PATH = `${setup.shared}/../shared/key-0`;
      if (kind === 'directory' || kind === 'symlink') {
        rmSync(key);
        if (kind === 'directory') mkdirSync(key);
        else symlinkSync(outside, key);
      }
      const result = setup.run();
      expect(result.status).toBe(2);
      expect(result.stderr).toContain('QQBOT_MODEL_CONFIG_KEK_PATH');
      expect(setup.mode(outside)).toBe(0o600);
      expect(readFileSync(outside, 'utf8')).toBe('outside-secret');
      expect(setup.captured().flatMap((call) => call.args)).not.toContain(outside);
    },
  );

  it.each([stateNames[0], secretNames[0]])('rejects symbolic links for %s', (name) => {
    const setup = createInstallation();
    const outside = join(setup.root, 'outside-auth');
    setup.file(outside, 'outside-secret', 0o600);
    rmSync(join(setup.auth, name));
    symlinkSync(outside, join(setup.auth, name));
    const result = setup.run();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('must not be a symbolic link');
    expect(setup.mode(outside)).toBe(0o600);
    expect(readFileSync(outside, 'utf8')).toBe('outside-secret');
  });
});
