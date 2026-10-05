import './fixtures.js';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { join, resolve } from 'node:path';
import { Script } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { createTempDir, OWNED_GROUP_ID, OWNED_USER_ID, shared } from './fixtures.js';

describe('probe-local-bot.sh', () => {
  it('documents group-only probing in controlled temporary identities', () => {
    const output = execFileSync('bash', [resolve(process.cwd(), 'scripts/probes/probe-local-bot.sh'), '--help'], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });

    expect(output).toContain('This probe is group-only');
    expect(output).toContain('prefix 880000');
    expect(output).toContain('prefix 890000');
    expect(output).toContain('$qqbot-group-probe');
    expect(output).toContain('PROBE_TRIGGER_PREFIX');
    expect(output).toContain('PROBE_ASSERT_FAILURES');
    expect(output).toContain('PROBE_PRESET_ID');
    expect(output).toContain('--sequence');
    expect(output).not.toContain('PROBE_TAB');
    expect(output).not.toContain('PROBE_ROOM_MODEL');
  });

  it('rejects a second probe while another process owns the lock', () => {
    const dir = createTempDir();
    mkdirSync(join(dir, 'scripts/lib'), { recursive: true });
    mkdirSync(join(dir, '.runtime/tmp/probe-runtime'), { recursive: true });
    cpSync(resolve('scripts/probes/probe-local-bot.sh'), join(dir, 'scripts/probes/probe-local-bot.sh'));
    cpSync(resolve('scripts/probes/lib/probe-local-bot-shared.cjs'), join(dir, 'scripts/probes/lib/probe-local-bot-shared.cjs'));
    const result = spawnSync('bash', ['-c', 'exec 8>"$1"; flock -n 8; bash "$2" "saki test"',
      'probe-lock-test', join(dir, shared.PROBE_LOCK_FILE), join(dir, 'scripts/probes/probe-local-bot.sh')], {
      cwd: dir, encoding: 'utf8', timeout: 5000,
      env: { ...process.env, FAKE_USER_ID: OWNED_USER_ID, FAKE_GROUP_ID: OWNED_GROUP_ID },
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Another group probe is already running');
  });

  it('rejects a symbolic-link lock before opening it', () => {
    const dir = createTempDir();
    const scriptsDir = join(dir, 'scripts/probes');
    const libraryDir = join(scriptsDir, 'lib');
    const runtimeDir = join(dir, '.runtime/tmp', 'probe-runtime');
    const lockPath = join(dir, shared.PROBE_LOCK_FILE);
    const targetPath = join(dir, 'must-not-be-truncated.txt');
    mkdirSync(libraryDir, { recursive: true });
    mkdirSync(runtimeDir, { recursive: true });
    cpSync(resolve(process.cwd(), 'scripts/probes/probe-local-bot.sh'), join(scriptsDir, 'probe-local-bot.sh'));
    cpSync(
      resolve(process.cwd(), 'scripts/probes/lib/probe-local-bot-shared.cjs'),
      join(libraryDir, 'probe-local-bot-shared.cjs'),
    );
    writeFileSync(targetPath, 'preserve-me');
    symlinkSync(targetPath, lockPath);

    const result = spawnSync('bash', [join(scriptsDir, 'probe-local-bot.sh'), 'saki test'], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...process.env,
        FAKE_USER_ID: OWNED_USER_ID,
        FAKE_GROUP_ID: OWNED_GROUP_ID,
      },
    });

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('lock file must not be a symbolic link');
    expect(readFileSync(targetPath, 'utf8')).toBe('preserve-me');
  });

  it('keeps the inspector runtime function syntactically valid after helper injection', () => {
    const shell = readFileSync(resolve(process.cwd(), 'scripts/probes/probe-local-bot.sh'), 'utf8');
    const marker = 'functionDeclaration: `async function(input';
    const markerIndex = shell.indexOf(marker);
    const bodyStart = shell.indexOf('`', markerIndex) + 1;
    const bodyEnd = shell.indexOf('`,\n      arguments:', bodyStart);
    expect(markerIndex).toBeGreaterThanOrEqual(0);
    expect(bodyEnd).toBeGreaterThan(bodyStart);
    let source = shell.slice(bodyStart, bodyEnd);
    const replacements: Record<string, string> = {
      latestTerminalOrchestrationSource: shared.latestTerminalOrchestration.toString(),
      isSuccessfulDeliveryCaptureSource: shared.isSuccessfulDeliveryCapture.toString(),
      isCaptureAfterOrchestrationSource: shared.isCaptureAfterOrchestration.toString(),
      evaluateTurnTerminalSource: shared.evaluateTurnTerminal.toString(),
      normalizeVisibleContentSource: shared.normalizeVisibleContent.toString(),
      resolveOwnedProbeTurnCaptureSource: shared.resolveOwnedProbeTurnCapture.toString(),
      serializePayloadSource: shared.serializePayload.toString(),
    };
    for (const [name, implementation] of Object.entries(replacements)) {
      source = source.replace(`\${${name}}`, implementation);
    }
    expect(() => new Script(`(${source})`, { filename: 'probe-local-bot.runtime.cjs' })).not.toThrow();
  });

  it('rejects the real acceptance group and uncontrolled identities before runtime access', () => {
    const script = resolve(process.cwd(), 'scripts/probes/probe-local-bot.sh');
    const live = spawnSync('bash', [script, 'saki test'], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        FAKE_USER_ID: OWNED_USER_ID,
        FAKE_GROUP_ID: shared.LIVE_ACCEPTANCE_GROUP_ID,
      },
    });
    expect(live.status).toBe(2);
    expect(live.stderr).toContain('cannot be used by probe-local-bot.sh');

    const uncontrolled = spawnSync('bash', [script, 'saki test'], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        FAKE_USER_ID: '9177543201',
        FAKE_GROUP_ID: OWNED_GROUP_ID,
      },
    });
    expect(uncontrolled.status).toBe(2);
    expect(uncontrolled.stderr).toContain('controlled temporary namespace');
  });

  it('requires every probe to use its isolated owned conversation', () => {
    const result = spawnSync(
      'bash',
      [resolve(process.cwd(), 'scripts/probes/probe-local-bot.sh'), 'saki test'],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: {
          ...process.env,
          PROBE_ISOLATED_ROOM: '0',
        },
      },
    );
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('only operates owned temporary conversations');
  });

  it.each(['PROBE_TAB', 'PROBE_ROOM_MODEL'])('rejects the removed %s override before probing', (key) => {
    const result = spawnSync(
      'bash',
      [resolve(process.cwd(), 'scripts/probes/probe-local-bot.sh'), 'saki test'],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: {
          ...process.env,
          [key]: 'legacy-override',
        },
      },
    );

    expect(result.status).toBe(2);
    expect(result.stderr).toContain(
      'PROBE_TAB and PROBE_ROOM_MODEL are no longer supported',
    );
  });

  it('keeps automated full probes off the production acceptance group', () => {
    const result = spawnSync(
      'bash',
      [resolve(process.cwd(), 'scripts/probes/smoke-chat-replies.sh')],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: {
          ...process.env,
          FAKE_GROUP_ID: shared.LIVE_ACCEPTANCE_GROUP_ID,
          FAKE_USER_ID: OWNED_USER_ID,
          PROBE_MODE: 'stateful',
        },
      },
    );

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('controlled temporary');
  });

  it('fails explicitly when a selected voice acceptance case is not enabled', () => {
    const result = spawnSync(
      'bash',
      [resolve(process.cwd(), 'scripts/probes/smoke-chat-replies.sh')],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: {
          ...process.env,
          FAKE_GROUP_ID: OWNED_GROUP_ID,
          FAKE_USER_ID: OWNED_USER_ID,
          PROBE_MODE: 'cases',
          PROBE_CASE_IDS: 'explicit-voice',
          QQBOT_RUN_VOICE_SMOKE: '0',
          QQ_VOICE_OUTPUT_ENABLED: 'false',
        },
      },
    );

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('explicit-voice requires voice output');
  });
});
