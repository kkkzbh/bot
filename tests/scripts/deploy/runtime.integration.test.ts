import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseEnv } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'qqbot-deploy-runtime-'));
  tempDirs.push(dir);
  return dir;
}

function runDeploymentFailureScenario(mode: 'offline' | 'runtime'): {
  action: string;
  database: string;
  stopped: boolean;
} {
  const root = createTempDir();
  const database = join(root, 'koishi.db');
  const snapshot = join(root, 'koishi.snapshot.db');
  const stopped = join(root, 'stack.stopped');
  writeFileSync(database, 'snapshot-state\n');
  writeFileSync(snapshot, 'snapshot-state\n');
  const script = [
    'set -euo pipefail',
    'source "$1"',
    'TEST_DATABASE="$2"',
    'TEST_SNAPSHOT="$3"',
    'TEST_STOPPED="$4"',
    'TEST_MODE="$5"',
    'deployment_transaction_set_previous_app_existed 1',
    'deployment_transaction_begin_offline_activation',
    'deployment_transaction_mark_snapshot_complete',
    'deployment_transaction_mark_app_swap_intent',
    'deployment_transaction_mark_previous_app_moved',
    'deployment_transaction_mark_app_swapped 1',
    'stop_stack() { printf stopped > "${TEST_STOPPED}"; }',
    'restore_offline() { cp -- "${TEST_SNAPSHOT}" "${TEST_DATABASE}"; }',
    'if [[ "${TEST_MODE}" == "runtime" ]]; then',
    '  deployment_transaction_transfer_runtime_ownership',
    '  printf "unrelated-plugin-write\\n" >> "${TEST_DATABASE}"',
    'else',
    '  printf "offline-configuration-write\\n" >> "${TEST_DATABASE}"',
    'fi',
    'deployment_transaction_execute_activated_failure stop_stack restore_offline',
    'printf "%s" "${DEPLOYMENT_TRANSACTION_FAILURE_ACTION}"',
  ].join('\n');
  const action = execFileSync(
    'bash',
    [
      '-c',
      script,
      'deployment-fault-harness',
      join(process.cwd(), 'scripts/deploy/lib/deployment-transaction.sh'),
      database,
      snapshot,
      stopped,
      mode,
    ],
    { encoding: 'utf8' },
  );
  return {
    action,
    database: readFileSync(database, 'utf8'),
    stopped: readFileSync(stopped, 'utf8') === 'stopped',
  };
}

function runDurableRebootScenario(mode: 'offline' | 'runtime'): {
  database: string;
  enabled: boolean;
  stateExists: boolean;
  gates: string;
} {
  const root = createTempDir();
  const transaction = join(process.cwd(), 'scripts/deploy/lib/deployment-transaction.sh');
  const state = join(root, 'deployment.state');
  const database = join(root, 'koishi.db');
  const snapshot = join(root, 'koishi.snapshot.db');
  const enabled = join(root, 'qqbot.target.enabled');
  const gates = join(root, 'gates.log');
  writeFileSync(database, 'legacy-pair\n');
  writeFileSync(snapshot, 'legacy-pair\n');
  writeFileSync(enabled, 'enabled\n');

  const first = spawnSync('bash', ['-c', [
    'set -euo pipefail',
    'source "$1"',
    'TEST_ENABLED="$4"',
    'deployment_transaction_configure "$2" tx-reboot "$3" full start',
    'inhibit() { rm -f -- "$TEST_ENABLED"; }',
    'verify_inhibited() { [[ ! -e "$TEST_ENABLED" ]]; }',
    'deployment_transaction_begin_offline_activation inhibit verify_inhibited',
    'deployment_transaction_mark_snapshot_complete',
    'printf "v3-published\\n" >> "$5"',
    'if [[ "$6" == runtime ]]; then',
    '  deployment_transaction_mark_app_swap_intent',
    '  deployment_transaction_mark_app_swapped 0',
    '  deployment_transaction_transfer_runtime_ownership',
    'fi',
  ].join('\n'), 'first-installer',
  transaction, state, join(root, 'backup'), enabled, database, mode]);

  expect(first.error).toBeUndefined();
  expect(first.status, String(first.stderr)).toBe(0);

  execFileSync('bash', ['-c', [
    'set -euo pipefail',
    'source "$1"',
    'deployment_transaction_load_existing "$2"',
    '[[ ! -e "$4" ]]',
    'if [[ "$6" == offline ]]; then',
    '  [[ "$DEPLOYMENT_TRANSACTION_PHASE" == offline-snapshot-ready ]]',
    '  cp -- "$7" "$5"',
    '  deployment_transaction_mark_restore_verification',
    'else',
    '  [[ "$DEPLOYMENT_TRANSACTION_PHASE" == runtime-bootstrap ]]',
    '  printf "runtime-gate\\n" >> "$8"',
    '  deployment_transaction_mark_runtime_phase runtime-final',
    'fi',
    'touch "$4"',
    'deployment_transaction_complete',
  ].join('\n'), 'second-installer',
  transaction, state, join(root, 'backup'), enabled, database, mode, snapshot, gates]);

  return {
    database: readFileSync(database, 'utf8'),
    enabled: existsSync(enabled),
    stateExists: existsSync(state),
    gates: existsSync(gates) ? readFileSync(gates, 'utf8') : '',
  };
}

function runAppSwapKillScenario(
  killPoint: 'after-previous-rename' | 'after-new-rename',
): {
  activeApp: string;
  failedNewApp: string | null;
  phase: string;
} {
  const root = createTempDir();
  const transaction = join(process.cwd(), 'scripts/deploy/lib/deployment-transaction.sh');
  const state = join(root, 'deployment.state');
  const appRoot = join(root, 'app');
  const workRoot = join(root, 'work');
  const previousRoot = join(root, 'backup/previous-app');
  const failedRoot = join(root, 'backup/failed-new-app');
  mkdirSync(appRoot, { recursive: true });
  mkdirSync(workRoot, { recursive: true });
  mkdirSync(join(root, 'backup'), { recursive: true });
  writeFileSync(join(appRoot, 'version'), 'old-app\n');
  writeFileSync(join(workRoot, 'version'), 'new-app\n');

  const first = spawnSync('bash', ['-c', [
    'set -euo pipefail',
    'source "$1"',
    'deployment_transaction_configure "$2" tx-app-swap "$3" full start',
    'deployment_transaction_set_previous_app_existed 1',
    'deployment_transaction_begin_offline_activation',
    'deployment_transaction_mark_snapshot_complete',
    'APP_ROOT="$4"',
    'WORK_ROOT="$5"',
    'PREVIOUS_ROOT="$6"',
    'KILL_POINT="$7"',
    'mv() {',
    '  command mv "$@"',
    '  if [[ "$1" == "$APP_ROOT" && "$2" == "$PREVIOUS_ROOT" && "$KILL_POINT" == after-previous-rename ]]; then',
    '    exit 91',
    '  fi',
    '  if [[ "$1" == "$WORK_ROOT" && "$2" == "$APP_ROOT" && "$KILL_POINT" == after-new-rename ]]; then',
    '    exit 92',
    '  fi',
    '}',
    'deployment_transaction_swap_application "$APP_ROOT" "$WORK_ROOT" "$PREVIOUS_ROOT"',
  ].join('\n'), 'first-installer',
  transaction, state, join(root, 'backup'), appRoot, workRoot, previousRoot, killPoint], {
    encoding: 'utf8',
  });
  const expectedStatus = killPoint === 'after-previous-rename' ? 91 : 92;
  if (first.status !== expectedStatus) {
    throw new Error(`kill-point installer exited ${String(first.status)}: ${first.stderr}`);
  }

  const phase = execFileSync('bash', ['-c', [
    'set -euo pipefail',
    'source "$1"',
    'deployment_transaction_load_existing "$2"',
    'phase="$DEPLOYMENT_TRANSACTION_PHASE"',
    'deployment_transaction_restore_application "$3" "$4" "$5"',
    'printf "%s" "$phase"',
  ].join('\n'), 'second-installer',
  transaction, state, appRoot, previousRoot, failedRoot], { encoding: 'utf8' });

  return {
    activeApp: readFileSync(join(appRoot, 'version'), 'utf8'),
    failedNewApp: existsSync(join(failedRoot, 'version'))
      ? readFileSync(join(failedRoot, 'version'), 'utf8')
      : null,
    phase,
  };
}

function runDurableSnapshotScenario(): {
  config: string;
  databaseValue: string;
  phase: string;
} {
  const root = createTempDir();
  const transaction = join(process.cwd(), 'scripts/deploy/lib/deployment-transaction.sh');
  const state = join(root, 'deployment.state');
  const backup = join(root, 'backup');
  const paths = join(backup, 'paths');
  const config = join(root, 'runtime.conf');
  const database = join(root, 'koishi.db');
  mkdirSync(backup, { recursive: true });
  writeFileSync(config, 'before\n');
  execFileSync('python3', ['-c', [
    'import sqlite3, sys',
    'db = sqlite3.connect(sys.argv[1])',
    'db.execute("CREATE TABLE state (value TEXT NOT NULL)")',
    'db.execute("INSERT INTO state VALUES (?)", ("before",))',
    'db.commit()',
    'db.close()',
  ].join('\n'), database]);

  const phase = execFileSync('bash', ['-c', [
    'set -euo pipefail',
    'source "$1"',
    'deployment_transaction_configure "$2" tx-snapshot "$3" full start',
    'deployment_transaction_begin_offline_activation',
    'deployment_transaction_snapshot_path "$4" config "$5"',
    'deployment_transaction_snapshot_database "$4" "$6"',
    '[[ -f "$4/config/present" ]]',
    '[[ -f "$4/database/present" ]]',
    '[[ -z "$(find "$4" -maxdepth 1 -name ".*.tmp.*" -print -quit)" ]]',
    'deployment_transaction_mark_snapshot_complete',
    'printf "after\\n" > "$5"',
    'python3 - "$6" <<\'PY\'',
    'import sqlite3',
    'import sys',
    'db = sqlite3.connect(sys.argv[1])',
    'db.execute("UPDATE state SET value = ?", ("after",))',
    'db.commit()',
    'db.close()',
    'PY',
    'deployment_transaction_restore_snapshot_path "$4" config "$5"',
    'deployment_transaction_restore_database_snapshot "$4" "$6"',
    'deployment_transaction_validate_sqlite_database "$6"',
    'printf "%s" "$DEPLOYMENT_TRANSACTION_PHASE"',
  ].join('\n'), 'snapshot-harness',
  transaction, state, backup, paths, config, database], { encoding: 'utf8' });

  const databaseValue = execFileSync('python3', ['-c', [
    'import sqlite3, sys',
    'db = sqlite3.connect(sys.argv[1])',
    'print(db.execute("SELECT value FROM state").fetchone()[0], end="")',
    'db.close()',
  ].join('\n'), database], { encoding: 'utf8' });

  return {
    config: readFileSync(config, 'utf8'),
    databaseValue,
    phase,
  };
}

function runBootOwnershipResumeScenario(): {
  enabled: boolean;
  stateAfterFailure: boolean;
  stateAfterResume: boolean;
} {
  const root = createTempDir();
  const transaction = join(process.cwd(), 'scripts/deploy/lib/deployment-transaction.sh');
  const state = join(root, 'deployment.state');
  const backup = join(root, 'backup');
  const enabled = join(root, 'qqbot.target.enabled');
  mkdirSync(backup, { recursive: true });

  execFileSync('bash', ['-c', [
    'set -euo pipefail',
    'source "$1"',
    'deployment_transaction_configure "$2" tx-boot "$3" full start',
    'deployment_transaction_set_previous_app_existed 1',
    'deployment_transaction_begin_offline_activation',
    'deployment_transaction_mark_snapshot_complete',
    'deployment_transaction_mark_restore_verification',
    'enable_fails() { return 73; }',
    'if deployment_transaction_complete_after_boot_verification enable_fails; then',
    '  exit 90',
    'fi',
    '[[ -f "$2" ]]',
  ].join('\n'), 'first-installer', transaction, state, backup]);
  const stateAfterFailure = existsSync(state);

  execFileSync('bash', ['-c', [
    'set -euo pipefail',
    'source "$1"',
    'deployment_transaction_load_existing "$2"',
    'ENABLED_PATH="$3"',
    'enable_and_verify() {',
    '  touch "$ENABLED_PATH"',
    '  [[ -f "$ENABLED_PATH" ]]',
    '}',
    'deployment_transaction_complete_after_boot_verification enable_and_verify',
  ].join('\n'), 'second-installer', transaction, state, enabled]);

  return {
    enabled: existsSync(enabled),
    stateAfterFailure,
    stateAfterResume: existsSync(state),
  };
}

function runCorruptSnapshotRestoreScenario(): string {
  const root = createTempDir();
  const transaction = join(process.cwd(), 'scripts/deploy/lib/deployment-transaction.sh');
  const paths = join(root, 'backup/paths');
  const database = join(root, 'koishi.db');
  mkdirSync(join(root, 'backup'), { recursive: true });
  execFileSync('python3', ['-c', [
    'import sqlite3, sys',
    'db = sqlite3.connect(sys.argv[1])',
    'db.execute("CREATE TABLE state (value TEXT NOT NULL)")',
    'db.execute("INSERT INTO state VALUES (?)", ("before",))',
    'db.commit()',
    'db.close()',
  ].join('\n'), database]);

  execFileSync('bash', ['-c', [
    'set -euo pipefail',
    'source "$1"',
    'deployment_transaction_snapshot_database "$2" "$3"',
    'python3 - "$3" <<\'PY\'',
    'import sqlite3',
    'import sys',
    'db = sqlite3.connect(sys.argv[1])',
    'db.execute("UPDATE state SET value = ?", ("after",))',
    'db.commit()',
    'db.close()',
    'PY',
    'printf "corrupt" > "$2/database/koishi.db"',
    'if deployment_transaction_restore_database_snapshot "$2" "$3"; then',
    '  exit 90',
    'fi',
    'deployment_transaction_validate_sqlite_database "$3"',
  ].join('\n'), 'corrupt-snapshot-harness', transaction, paths, database], {
    stdio: 'pipe',
  });

  return execFileSync('python3', ['-c', [
    'import sqlite3, sys',
    'db = sqlite3.connect(sys.argv[1])',
    'print(db.execute("SELECT value FROM state").fetchone()[0], end="")',
    'db.close()',
  ].join('\n'), database], { encoding: 'utf8' });
}

describe('deployment transaction ownership', () => {
  it('restores the database while the application stack has never started', () => {
    const result = runDeploymentFailureScenario('offline');

    expect(result.action).toBe('restore-offline-snapshot');
    expect(result.database).toBe('snapshot-state\n');
    expect(result.stopped).toBe(true);
  });

  it('keeps post-start database writes and requires roll-forward after a gate failure', () => {
    const result = runDeploymentFailureScenario('runtime');

    expect(result.action).toBe('stop-and-roll-forward');
    expect(result.database).toBe('snapshot-state\nunrelated-plugin-write\n');
    expect(result.stopped).toBe(true);
  });

  it('survives a reboot after application publication and restores the offline snapshot before boot', () => {
    const result = runDurableRebootScenario('offline');

    expect(result.database).toBe('legacy-pair\n');
    expect(result.enabled).toBe(true);
    expect(result.stateExists).toBe(false);
  });

  it('resumes the runtime gate on a second installer run before boot enablement', () => {
    const result = runDurableRebootScenario('runtime');

    expect(result.database).toBe('legacy-pair\nv3-published\n');
    expect(result.gates).toBe('runtime-gate\n');
    expect(result.enabled).toBe(true);
    expect(result.stateExists).toBe(false);
  });

  it('restores the old app when killed immediately after moving APP_ROOT aside', () => {
    const result = runAppSwapKillScenario('after-previous-rename');

    expect(result.phase).toBe('app-swap-intent');
    expect(result.activeApp).toBe('old-app\n');
    expect(result.failedNewApp).toBeNull();
  });

  it('restores the old app and isolates the new app when killed after publishing APP_ROOT', () => {
    const result = runAppSwapKillScenario('after-new-rename');

    expect(result.phase).toBe('app-previous-moved');
    expect(result.activeApp).toBe('old-app\n');
    expect(result.failedNewApp).toBe('new-app\n');
  });

  it('publishes complete path and SQLite snapshots before advancing the durable phase', () => {
    const result = runDurableSnapshotScenario();

    expect(result.phase).toBe('offline-snapshot-ready');
    expect(result.config).toBe('before\n');
    expect(result.databaseValue).toBe('before');
  });

  it('keeps restore state resumable until boot ownership is enabled and verified', () => {
    const result = runBootOwnershipResumeScenario();

    expect(result.stateAfterFailure).toBe(true);
    expect(result.enabled).toBe(true);
    expect(result.stateAfterResume).toBe(false);
  });

  it('rejects a corrupt SQLite snapshot before replacing the live database', () => {
    expect(runCorruptSnapshotRestoreScenario()).toBe('after');
  });
});

describe('server runtime artifact rendering', () => {

  it('renders PMHQ as a health-bound Quadlet service', () => {
    const root = createTempDir();
    const systemdDir = join(root, 'systemd');
    const quadletDir = join(root, 'quadlet');
    const journaldDir = join(root, 'journald');
    const appDir = join(root, 'app/qqbot');
    const dataDir = join(root, 'data');
    const sharedDir = join(root, 'shared');

    execFileSync('node', [join(process.cwd(), 'scripts/deploy/systemd/render-systemd.mjs')], {
      env: {
        ...process.env,
        QQBOT_APP_DIR: appDir,
        QQBOT_DATA_DIR: dataDir,
        QQBOT_SHARED_DIR: sharedDir,
        QQBOT_SYSTEMD_DIR: systemdDir,
        QQBOT_QUADLET_DIR: quadletDir,
        QQBOT_JOURNALD_DROP_IN_DIR: journaldDir,
        PMHQ_BIND_HOST: '127.0.0.1',
        PMHQ_PORT: '13000',
      },
      stdio: 'pipe',
    });

    const quadlet = readFileSync(join(quadletDir, 'qqbot-pmhq.container'), 'utf8');
    const llbot = readFileSync(join(systemdDir, 'qqbot-llbot.service'), 'utf8');
    const koishi = readFileSync(join(systemdDir, 'qqbot-koishi.service'), 'utf8');
    const journald = readFileSync(join(journaldDir, 'qqbot-retention.conf'), 'utf8');
    const control = readFileSync(join(systemdDir, 'qqbot-control.service'), 'utf8');
    const target = readFileSync(join(systemdDir, 'qqbot.target'), 'utf8');
    const properties = (unit: string, name: string) => unit.split('\n')
      .filter((line) => line.startsWith(`${name}=`)).map((line) => line.slice(name.length + 1));
    expect(properties(control, 'PartOf')).toEqual([]);
    expect(properties(control, 'WantedBy')).toEqual(['multi-user.target']);
    expect(properties(target, 'Wants')[0].split(' ')).toEqual([
      'qqbot-llbot.service', 'qqbot-koishi.service', 'qqbot-open-terminal.service', 'qqbot-embedding.service',
      'qqbot-voice-tts.service', 'qqbot-voice-asr.service',
      'cloudflared-qqbot-hbu-jw.service', 'cloudflared-qqbot-genshin.service', 'cloudflared-qqbot-nte.service',
      'qqbot-hbu-webvpn.service', 'qqbot-sms-hub.service', 'cloudflared-qqbot-sms.service',
    ]);
    for (const name of ['qqbot-hbu-webvpn.service', 'qqbot-sms-hub.service', 'cloudflared-qqbot-sms.service']) {
      const unit = readFileSync(join(systemdDir, name), 'utf8');
      expect(properties(unit, 'PartOf')).toEqual(['qqbot.target']);
      expect(properties(unit, 'WantedBy')).toEqual(['qqbot.target']);
    }
    const hbu = readFileSync(join(systemdDir, 'qqbot-hbu-webvpn.service'), 'utf8');
    expect(properties(hbu, 'ExecStart')).toEqual([`/usr/bin/node ${appDir}/services/hbu/main.mjs`]);
    expect(properties(hbu, 'ReadWritePaths')).toEqual([`${dataDir}/hbu/webvpn`]);
    expect(properties(hbu, 'Environment')).toContain(`STATE_DIRECTORY=${dataDir}/hbu/webvpn`);
    expect(properties(hbu, 'LoadCredentialEncrypted')).toContain(`hbu-webvpn-broker:${sharedDir}/hbu/hbu-webvpn-broker.cred`);
    const sms = readFileSync(join(systemdDir, 'qqbot-sms-hub.service'), 'utf8');
    expect(properties(sms, 'ExecStart')).toEqual([`/usr/bin/node ${appDir}/scripts/runtime/hbu/sms-hub.mjs %d/config ${dataDir}/hbu/sms/messages.db`]);
    expect(properties(sms, 'LoadCredential')).toEqual([`config:${sharedDir}/hbu/sms-hub.json`]);
    const smsTunnel = readFileSync(join(systemdDir, 'cloudflared-qqbot-sms.service'), 'utf8');
    expect(properties(smsTunnel, 'LoadCredential')).toEqual([`tunnel-token:${sharedDir}/hbu/sms-tunnel.token`]);
    expect(properties(smsTunnel, 'ExecStart')[0]).toContain('--token-file %d/tunnel-token');
    const nteTunnel = readFileSync(join(systemdDir, 'cloudflared-qqbot-nte.service'), 'utf8');
    expect(properties(nteTunnel, 'PartOf')).toEqual(['qqbot.target']);
    expect(properties(nteTunnel, 'ExecStart')).toEqual(['/usr/local/bin/cloudflared tunnel --no-autoupdate --protocol http2 run --token-file /etc/cloudflared/qqbot-nte.token --url http://127.0.0.1:5140']);
    expect(properties(koishi, 'PartOf')).toEqual(['qqbot.target']);
    const tts = readFileSync(join(systemdDir, 'qqbot-voice-tts.service'), 'utf8');
    expect(properties(tts, 'User')).toEqual(['qqbot']);
    expect(properties(tts, 'PartOf')).toEqual(['qqbot.target']);
    expect(properties(tts, 'ConditionPathExists')).toEqual([`${sharedDir}/.env.voice-tts`]);
    expect(properties(tts, 'EnvironmentFile')).toEqual([`${sharedDir}/.env.voice-tts`]);
    expect(properties(tts, 'WorkingDirectory')).toEqual([`${dataDir}/voice/tts-runtime`]);
    expect(properties(tts, 'MemoryMax')).toEqual(['6G']);
    expect(properties(tts, 'MemorySwapMax')).toEqual(['0']);
    expect(properties(tts, 'ExecStartPost')).toEqual([`/usr/bin/python3 ${appDir}/services/voice-tts/wait-ready.py`]);
    expect(properties(koishi, 'After')[0].split(' ')).toContain('qqbot-voice-tts.service');
    const asr = readFileSync(join(systemdDir, 'qqbot-voice-asr.service'), 'utf8');
    expect(properties(asr, 'User')).toEqual(['qqbot']);
    expect(properties(asr, 'PartOf')).toEqual(['qqbot.target']);
    expect(properties(asr, 'ConditionPathExists')).toEqual([`${sharedDir}/.env.voice-asr`]);
    expect(properties(asr, 'EnvironmentFile')).toEqual([`${sharedDir}/.env.voice-asr`]);
    expect(properties(asr, 'ExecStart')).toEqual([
      `${dataDir}/voice/asr-runtime/venv/bin/python -m uvicorn app:APP --app-dir ${appDir}/services/voice-asr --host \${VOICE_ASR_HOST} --port \${VOICE_ASR_PORT}`,
    ]);
    expect(properties(asr, 'ExecStartPost')).toEqual([`/usr/bin/python3 ${appDir}/services/voice-asr/wait-ready.py`]);
    expect(properties(asr, 'MemoryMax')).toEqual(['1G']);
    expect(properties(koishi, 'After')[0].split(' ')).toContain('qqbot-voice-asr.service');
    expect(properties(control, 'Environment')).toContain(`QQBOT_VOICE_TTS_ENV_FILE=${sharedDir}/.env.voice-tts`);
    const terminal = readFileSync(join(quadletDir, 'qqbot-open-terminal.container'), 'utf8');
    expect(properties(terminal, 'PublishPort')).toEqual(['127.0.0.1:18890:8000']);
    expect(properties(terminal, 'Volume')).toEqual([`${dataDir}/open-terminal:/home/user:Z`]);
    expect(properties(terminal, 'PartOf')).toEqual(['qqbot.target']);
    expect(properties(terminal, 'WorkingDir')).toEqual(['/home/user']);
    expect(properties(terminal, 'EnvironmentFile')).toEqual([`${sharedDir}/.env.open-terminal`]);
    expect(properties(koishi, 'EnvironmentFile')).toContain(`${sharedDir}/.env.open-terminal`);
    expect(properties(terminal, 'PodmanArgs')[0]).toMatch(/--memory=\S+ --cpus=\S+ --pids-limit=\d+/);
    const embedding = readFileSync(join(quadletDir, 'qqbot-embedding.container'), 'utf8');
    expect(properties(embedding, 'PublishPort')).toEqual(['127.0.0.1:5163:8080']);
    expect(properties(embedding, 'Image')[0]).toMatch(/^ghcr\.io\/ggml-org\/llama\.cpp@sha256:[0-9a-f]{64}$/);
    expect(properties(embedding, 'Volume')).toEqual([`${dataDir}/embedding/models:/models:ro,Z`]);
    expect(properties(embedding, 'EnvironmentFile')).toEqual([`${sharedDir}/.env.embedding`]);
    expect(properties(embedding, 'PartOf')).toEqual(['qqbot.target']);
    expect(properties(embedding, 'Notify')).toEqual(['healthy']);
    expect(properties(embedding, 'Exec')[0]).toContain('--embedding --pooling last');
    expect(properties(embedding, 'PodmanArgs')[0]).toMatch(/--memory=\S+ --cpus=\S+ --pids-limit=\d+/);
    expect(properties(koishi, 'After')[0].split(' ')).toContain('qqbot-embedding.service');
    expect(properties(koishi, 'EnvironmentFile')).toContain(`${sharedDir}/.env.embedding`);

    expect(properties(koishi, 'Environment')).toContain('KOISHI_PORT=5141');

    expect(quadlet).toContain('ContainerName=pmhq');
    expect(properties(quadlet, 'WorkingDirectory')).toEqual([`${dataDir}/pmhq`]);
    expect(quadlet).toContain(`EnvironmentFile=${sharedDir}/.env.pmhq`);
    expect(quadlet).toContain(`Volume=${dataDir}/pmhq/QQ:/root/.config/QQ:Z`);
    // QQ receives the stop signal and time to exit instead of a SIGKILL after 10s.
    expect(quadlet).toContain(`Volume=${dataDir}/pmhq/entrypoint.sh:/qqbot-entrypoint.sh:ro`);
    expect(properties(quadlet, 'Entrypoint')).toEqual(['/qqbot-entrypoint.sh']);
    expect(properties(quadlet, 'RunInit')).toEqual(['true']);
    expect(properties(quadlet, 'StopTimeout')).toEqual(['30']);
    expect(properties(quadlet, 'ExecStartPre')).toContain(
      `/usr/bin/install -m 0755 ${appDir}/scripts/runtime/pmhq/pmhq-entrypoint.sh ${dataDir}/pmhq/entrypoint.sh`,
    );
    expect(quadlet).toContain('Notify=healthy');
    expect(quadlet).toContain('HealthOnFailure=kill');
    expect(quadlet).toContain('Restart=on-failure');
    expect(llbot).toContain('Wants=network-online.target qqbot-pmhq.service');
    expect(koishi).toContain('Wants=network-online.target qqbot-llbot.service qqbot-open-terminal.service qqbot-hbu-webvpn.service');
    expect(koishi).toContain(`LoadCredentialEncrypted=hbu-webvpn-broker:${sharedDir}/hbu/hbu-webvpn-broker.cred`);
    expect(koishi).toContain('Environment=HBU_JW_WEBVPN_BROKER_TOKEN_FILE=%d/hbu-webvpn-broker');
    expect(koishi).toContain(`Environment=CHATLUNA_BUNDLED_CONTEXT_PRESET_DIR=${appDir}/data/chathub/context-presets`);
    expect(koishi).toContain(`Environment=CHATLUNA_RUNTIME_CONTEXT_PRESET_DIR=${dataDir}/chathub/context-presets`);
    expect(koishi).toContain(`Environment=CHATLUNA_BUNDLED_ROLE_PRESET_DIR=${appDir}/data/chathub/role-presets`);
    expect(koishi).toContain(`Environment=CHATLUNA_RUNTIME_ROLE_PRESET_DIR=${dataDir}/chathub/role-presets`);
    expect(koishi).toContain(`Environment=CHATLUNA_ARCHIVE_DIR=${dataDir}/chatluna/archive`);
    expect(koishi).toContain(
      `Environment=CHATLUNA_SEARCH_SERVICE_ARTIFACT_DIR=${dataDir}/chatluna/web-artifacts`,
    );
    expect(koishi).toContain(`ExecStartPre=/usr/bin/install -d -m 700 ${dataDir}/chatluna/archive`);
    expect(koishi).toContain(
      `ExecStartPre=/usr/bin/install -d -m 700 ${dataDir}/chatluna/web-artifacts`,
    );
    expect(koishi).toContain(`ExecStartPre=/usr/bin/install -d -m 700 ${dataDir}/chatluna/agents`);
    expect(koishi).toContain('RuntimeDirectory=qqbot');
    expect(koishi).toContain('RuntimeDirectoryMode=0700');
    expect(koishi).toContain('User=qqbot');
    expect(koishi).toContain('Group=qqbot');
    expect(koishi).toContain('SupplementaryGroups=systemd-journal');
    expect(koishi).toContain(`Environment=HOME=${dataDir}/qqbot-home`);
    expect(koishi).toContain('Environment=XDG_RUNTIME_DIR=/run/qqbot');
    expect(koishi).toContain('TimeoutStopSec=60');
    expect(journald).toContain('Storage=persistent');
    expect(journald).toContain('SystemMaxUse=4G');
    expect(journald).toContain('SystemKeepFree=20G');
  });

  it('keeps bundled and persistent catalogs at distinct deployment locations', () => {
    const env = parseEnv(readFileSync('config/.env.server.example', 'utf8'));
    expect(env.CHATLUNA_BUNDLED_CONTEXT_PRESET_DIR).toBe('/opt/qqbot/app/qqbot/data/chathub/context-presets');
    expect(env.CHATLUNA_RUNTIME_CONTEXT_PRESET_DIR).toBe('/opt/qqbot/data/chathub/context-presets');
    expect(env.CHATLUNA_BUNDLED_ROLE_PRESET_DIR).toBe('/opt/qqbot/app/qqbot/data/chathub/role-presets');
    expect(env.CHATLUNA_RUNTIME_ROLE_PRESET_DIR).toBe('/opt/qqbot/data/chathub/role-presets');
  });

});
