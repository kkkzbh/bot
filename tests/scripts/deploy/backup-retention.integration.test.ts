import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTemporaryDirectory } from '../../support/temporary-directory';

const policy = join(process.cwd(), 'scripts/deploy/lib/deployment-transaction.sh');

function fixture() {
  const base = createTemporaryDirectory('deployment-retention-');
  for (const name of ['app', 'data', 'shared', 'backup']) mkdirSync(join(base, name));
  writeFileSync(join(base, 'data/live.db'), 'live database');
  writeFileSync(join(base, 'shared/config'), 'live configuration');
  return base;
}

function history(base: string, day: number, complete = true) {
  const name = `deploy-202609${String(day).padStart(2, '0')}T120000Z-100`;
  const root = join(base, 'backup', name);
  mkdirSync(join(root, 'paths'), { recursive: true });
  writeFileSync(join(root, 'paths/snapshot'), `snapshot ${day}`);
  if (complete) {
    mkdirSync(join(root, 'previous-app/qqbot'), { recursive: true });
    writeFileSync(join(root, 'previous-app/qqbot/package.json'), '{}');
    symlinkSync(join(base, 'data'), join(root, 'previous-app/qqbot/data'));
  }
  return name;
}

function prune(base: string, args: string[] = ['--apply'], lockSetup = '') {
  return spawnSync('bash', ['-c', [
    'set -euo pipefail',
    'source "$1"',
    'shift',
    lockSetup,
    'deployment_transaction_prune_backups "$@"',
  ].join('\n'), 'retention-test', policy, base, ...args], { encoding: 'utf8' });
}

describe('deployment backup retention', () => {
  it.each(['complete', 'cleanup-failure', 'installed-stopped'] as const)(
    'runs the installer exit boundary for %s without stopping the committed application', (mode) => {
      const base = fixture();
      for (const day of [1, 2, 3]) history(base, day);
      if (mode === 'cleanup-failure') writeFileSync(join(base, 'backup/operator-copy'), 'unmanaged');
      if (mode === 'installed-stopped') writeFileSync(join(base, 'shared/deployment-transaction.state'), 'pending');

      const harnessDir = join(base, 'installer');
      mkdirSync(join(harnessDir, 'lib'), { recursive: true });
      for (const name of ['deployment-transaction.sh', 'runtime-ownership.sh']) {
        symlinkSync(join(process.cwd(), 'scripts/deploy/lib', name), join(harnessDir, 'lib', name));
      }
      const installer = readFileSync(join(process.cwd(), 'scripts/deploy/installer.sh'), 'utf8');
      const boundary = 'trap finish_installation EXIT';
      expect(installer).toContain(boundary);
      const harness = join(harnessDir, 'exit.sh');
      writeFileSync(harness, installer.slice(0, installer.indexOf(boundary) + boundary.length) + '\n' + [
        'exec 9>"${SHARED_DIR}/deployment-installer.lock"',
        'flock -n 9',
        `DEPLOYMENT_TRANSACTION_PHASE=${mode === 'installed-stopped' ? 'installed-stopped' : 'complete'}`,
        'ACTIVATION_STARTED=1',
        'systemctl() { printf called >> "${BASE_DIR}/unexpected-service-operation"; }',
        'exit 0',
      ].join('\n'));
      const result = spawnSync('bash', [harness], {
        encoding: 'utf8', env: { ...process.env, QQBOT_BASE_DIR: base },
      });
      expect(result.status, result.stderr).toBe(mode === 'cleanup-failure' ? 1 : 0);
      expect(existsSync(join(base, 'unexpected-service-operation'))).toBe(false);
      expect(readdirSync(join(base, 'backup'))).toHaveLength(mode === 'complete' ? 2 : mode === 'cleanup-failure' ? 4 : 3);
      expect(readFileSync(join(base, 'data/live.db'), 'utf8')).toBe('live database');
    },
  );

  it('keeps two histories by transaction time, removes scratch, and preserves live data', () => {
    const base = fixture();
    const first = history(base, 1);
    history(base, 2);
    const third = history(base, 3);
    const fourth = history(base, 4);
    history(base, 5, false);
    utimesSync(join(base, 'backup', first), new Date(), new Date());

    const preview = prune(base, []);
    expect(preview.status, preview.stderr).toBe(0);
    expect(JSON.parse(preview.stdout).keep).toEqual([fourth, third]);
    expect(readdirSync(join(base, 'backup'))).toHaveLength(5);

    const result = prune(base);
    expect(result.status, result.stderr).toBe(0);
    expect(readdirSync(join(base, 'backup')).sort()).toEqual([third, fourth]);
    expect(readFileSync(join(base, 'backup', third, 'paths/snapshot'), 'utf8')).toBe('snapshot 3');
    expect(readFileSync(join(base, 'data/live.db'), 'utf8')).toBe('live database');
    expect(readFileSync(join(base, 'shared/config'), 'utf8')).toBe('live configuration');

    const sixth = history(base, 6);
    const again = prune(base);
    expect(again.status, again.stderr).toBe(0);
    expect(readdirSync(join(base, 'backup')).sort()).toEqual([fourth, sixth]);
  });

  it('preserves every backup while a recovery transaction exists', () => {
    const base = fixture();
    for (const day of [1, 2, 3]) history(base, day);
    writeFileSync(join(base, 'shared/deployment-transaction.state'), 'phase\truntime-final\n');
    const result = prune(base);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('deployment recovery is pending');
    expect(readdirSync(join(base, 'backup'))).toHaveLength(3);
  });

  it('serializes standalone cleanup with deployment and accepts the inherited installer lock', () => {
    const base = fixture();
    for (const day of [1, 2, 3]) history(base, day);
    const setup = 'exec 9>"$1/shared/deployment-installer.lock"\nflock -n 9';
    const blocked = prune(base, ['--apply'], setup);
    expect(blocked.status).toBe(1);
    expect(readdirSync(join(base, 'backup'))).toHaveLength(3);
    const inherited = prune(base, ['--apply', '--lock-fd', '9'], setup);
    expect(inherited.status, inherited.stderr).toBe(0);
    expect(readdirSync(join(base, 'backup'))).toHaveLength(2);
  });

  it('finishes removal of an interrupted obsolete history without using a third slot', () => {
    const base = fixture();
    const partial = history(base, 1);
    const second = history(base, 2);
    const third = history(base, 3);
    rmSync(join(base, 'backup', partial, 'previous-app/qqbot'), { recursive: true });
    const result = prune(base);
    expect(result.status, result.stderr).toBe(0);
    expect(readdirSync(join(base, 'backup')).sort()).toEqual([second, third]);
  });

  it.each(['root-symlink', 'history-symlink', 'unmanaged-entry', 'live-app-in-backup'] as const)(
    'rejects %s before removing any history', (mode) => {
      const base = fixture();
      const first = history(base, 1);
      history(base, 2);
      history(base, 3);
      if (mode === 'root-symlink') {
        const linked = fixture();
        rmSync(join(linked, 'backup'), { recursive: true });
        symlinkSync(join(base, 'backup'), join(linked, 'backup'));
        const result = prune(linked);
        expect(result.status).toBe(1);
      } else {
        if (mode === 'history-symlink') symlinkSync(join(base, 'data'), join(base, 'backup/deploy-20260904T120000Z-100'));
        if (mode === 'unmanaged-entry') writeFileSync(join(base, 'backup/manual-copy'), 'operator data');
        if (mode === 'live-app-in-backup') {
          rmSync(join(base, 'app'), { recursive: true });
          symlinkSync(join(base, 'backup', first, 'previous-app'), join(base, 'app'));
        }
        const result = prune(base);
        expect(result.status).toBe(1);
      }
      expect(existsSync(join(base, 'backup', first, 'paths/snapshot'))).toBe(true);
      expect(readFileSync(join(base, 'data/live.db'), 'utf8')).toBe('live database');
    },
  );
});
