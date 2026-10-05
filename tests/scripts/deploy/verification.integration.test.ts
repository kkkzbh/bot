import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTemporaryDirectory } from '../../support/temporary-directory';

describe('transaction-owned runtime verification', () => {
  it.each(['127.0.0.1', '0.0.0.0'])(
    'loads saved verification tools and validates the target environment (bind=%s)', (host) => {
      const base = createTemporaryDirectory('deployment-verifier-');
      const packageRoot = join(base, 'package');
      const installerDir = join(base, 'installer');
      const binDir = join(base, 'bin');
      for (const path of ['app/qqbot', 'data', 'shared', 'installer/lib', 'bin']) {
        mkdirSync(join(base, path), { recursive: true });
      }
      writeFileSync(join(base, 'app/qqbot/package.json'), '{}');
      writeFileSync(join(base, 'shared/.env.server'), [
        `KOISHI_HOST=${host}`,
        'QQBOT_ADMIN_ORIGIN=https://console.example.invalid',
        'QQBOT_ADMIN_SSH_ORIGIN=http://127.0.0.1:5140',
      ].join('\n') + '\n');

      for (const path of [
        'scripts/deploy/verify.sh',
        'scripts/deploy/validation/validate-admin-config.mjs',
        'scripts/runtime/verify-qqbot-host-runtime.sh',
      ]) {
        const target = join(packageRoot, 'qqbot', path);
        mkdirSync(join(target, '..'), { recursive: true });
        copyFileSync(resolve(path), target);
      }
      const bundle = join(base, 'qqbot.tar.gz');
      execFileSync('tar', ['-czf', bundle, '-C', packageRoot, 'qqbot']);
      for (const name of ['deployment-transaction.sh', 'runtime-ownership.sh']) {
        symlinkSync(resolve('scripts/deploy/lib', name), join(installerDir, 'lib', name));
      }

      const executable = (name: string, body: string) => {
        const path = join(binDir, name);
        writeFileSync(path, `#!/usr/bin/env bash\nset -euo pipefail\n${body}\n`);
        chmodSync(path, 0o755);
      };
      executable('node', `
        if [[ "\${1:-}" == */validate-admin-config.mjs ]]; then exec "$REAL_NODE" "$@"; fi
        printf '%s|%s\\n' "$QQBOT_APP_DIR" "$QQBOT_DATA_DIR" >> "$TEST_TRACE"
        cat >/dev/null
      `);
      executable('systemctl', 'if [[ "$1" == show ]]; then printf "qqbot\\n"; fi');
      executable('journalctl', 'exit 0');
      executable('runuser', 'exit 0');

      const installer = readFileSync(resolve('scripts/deploy/installer.sh'), 'utf8');
      const boundary = 'trap finish_installation EXIT';
      expect(installer).toContain(boundary);
      const harness = join(installerDir, 'verify.sh');
      writeFileSync(harness, installer.slice(0, installer.indexOf(boundary) + boundary.length) + '\n' + [
        'prepare_deployment_verifier',
        'rm -rf -- "$INSTALLER_DIR" "$TEST_PACKAGE_ROOT"',
        'verify_deployment_runtime "$VERIFY_SCOPE"',
      ].join('\n'));
      const trace = join(base, 'trace');
      const result = spawnSync('bash', [harness, bundle, 'koishi'], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH}`,
          REAL_NODE: process.execPath,
          QQBOT_BASE_DIR: base,
          QQBOT_VERIFY_ATTEMPTS: '1',
          TEST_PACKAGE_ROOT: packageRoot,
          TEST_TRACE: trace,
        },
      });
      expect(result.status, result.stderr).toBe(host === '127.0.0.1' ? 0 : 2);
      if (host === '127.0.0.1') {
        expect(result.stdout).toContain('loopback bind, browser origin, and SSH origin verified');
        expect(result.stdout).toContain('dialogue runtime is ready: OK');
        expect(new Set(readFileSync(trace, 'utf8').trim().split('\n'))).toEqual(
          new Set([`${join(base, 'app/qqbot')}|${join(base, 'data')}`]),
        );
      } else {
        expect(result.stderr).toContain('KOISHI_HOST must bind to a loopback address');
      }
    },
  );
});
