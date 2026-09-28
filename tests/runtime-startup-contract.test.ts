import ts from 'typescript';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'qqbot-runtime-contract-'));
  tempDirs.push(dir);
  return dir;
}

describe('runtime startup contract', () => {
  it.each(['ready', 'artifacts-failed'])('starts only after artifact verification: %s', (scenario) => {
    const dir = createTempDir();
    mkdirSync(join(dir, 'scripts'), { recursive: true });
    mkdirSync(join(dir, 'bin'));
    copyFileSync(resolve('scripts/run-koishi-with-env.sh'), join(dir, 'scripts/run-koishi-with-env.sh'));
    writeFileSync(join(dir, '.env.local'), 'QQBOT_TEST_SETTING=loaded\n');
    const executable = (file: string, content: string) => {
      writeFileSync(join(dir, file), `#!/usr/bin/env bash\nset -eu\n${content}\n`);
      chmodSync(join(dir, file), 0o755);
    };
    executable('bin/node', `
      printf 'artifacts:%s\\n' "$*" >> "$TEST_TRACE"
      [[ "$TEST_SCENARIO" != artifacts-failed ]] || exit 32
    `);
    executable('bin/pnpm', `
      printf 'runtime:%s:%s\\n' "$*" "$QQBOT_TEST_SETTING" >> "$TEST_TRACE"
    `);
    const trace = join(dir, 'trace');
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
      TEST_TRACE: trace, TEST_SCENARIO: scenario };
    for (const key of ['QQBOT_ENV_FILE', 'QQBOT_ENV_BASE_FILE', 'QQBOT_ENV_OVERRIDE_FILE']) delete env[key];
    const result = spawnSync('bash', [join(dir, 'scripts/run-koishi-with-env.sh')], { env, encoding: 'utf8' });
    const calls = readFileSync(trace, 'utf8').trim().split('\n');
    expect(calls[0]).toBe('artifacts:./scripts/verify-runtime-artifacts.mjs --config koishi.yml');
    expect(result.status).toBe(scenario === 'ready' ? 0 : 32);
    expect(calls.slice(1)).toEqual(scenario === 'ready' ? ['runtime:exec koishi start koishi.yml:loaded'] : []);
  });

  it.each(['none', 'ownership', 'compile'])('publishes staged artifacts only after a successful build (failure=%s)', (failure) => {
    const dir = createTempDir();
    for (const path of ['scripts', 'bin', 'dist', 'src/plugins/genshin/assets', 'src/plugins/hbu-jw/assets']) {
      mkdirSync(join(dir, path), { recursive: true });
    }
    writeFileSync(join(dir, 'dist/previous.txt'), 'previous build');
    copyFileSync(resolve('scripts/build-runtime.sh'), join(dir, 'scripts/build-runtime.sh'));
    const executable = (file: string, content: string) => {
      writeFileSync(join(dir, file), `#!/usr/bin/env bash\nset -eu\n${content}\n`);
      chmodSync(join(dir, file), 0o755);
    };
    executable('bin/pnpm', `
      test -f "$TEST_ROOT/dist/previous.txt"
      if [[ "$1" == exec ]]; then
        [[ "$TEST_FAIL_BUILD" != compile ]] || exit 33
        if [[ "$*" == *--noEmit* ]]; then exit 0; fi
        while [[ "$1" != --outDir ]]; do shift; done
        mkdir -p "$2"
        printf 'compiled' > "$2/current.txt"
      else
        mkdir -p "$QQBOT_ADMIN_OUT_DIR"
        printf '<html></html>' > "$QQBOT_ADMIN_OUT_DIR/index.js"
      fi
    `);
    executable('bin/node', `
      test -f "$TEST_ROOT/dist/previous.txt"
      if [[ "$1" == scripts/check-feature-command-boundaries.mjs ]]; then
        [[ "$TEST_FAIL_BUILD" != ownership ]] || exit 34
        exit 0
      fi
      if [[ "$1" == ./scripts/package-local-plugins.mjs ]]; then test -f "$2/current.txt"; exit; fi
      while [[ "$1" != --dist ]]; do shift; done
      test -f "$2/current.txt"
      test -f "$2/console/index.js"
    `);
    const result = spawnSync('bash', [join(dir, 'scripts/build-runtime.sh')], {
      encoding: 'utf8', env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
        TEST_ROOT: dir, TEST_FAIL_BUILD: failure },
    });
    expect(result.status).toBe(failure === 'compile' ? 33 : failure === 'ownership' ? 34 : 0);
    expect(existsSync(join(dir, 'dist/previous.txt'))).toBe(failure !== 'none');
    if (failure === 'none') expect(readFileSync(join(dir, 'dist/current.txt'), 'utf8')).toBe('compiled');
  });

  it('verifies local dist plugin artifacts and Console extension assets', () => {
    const dir = createTempDir();
    const configPath = join(dir, 'koishi.yml');
    const distDir = join(dir, 'dist');
    const scriptPath = resolve(process.cwd(), 'scripts/verify-runtime-artifacts.mjs');
    copyFileSync(resolve('package.json'), join(dir, 'package.json'));

    writeFileSync(
      configPath,
      [
        'plugins:',
        '  group:qqbot:',
        '    "@qqbot/admin-api:admin-api": {}',
        '    "@qqbot/reply:voice": {}',
      ].join('\n'),
      'utf8',
    );

    mkdirSync(join(distDir, 'plugins/shared/presets'), { recursive: true });
    const schemaSource = readFileSync(resolve('src/plugins/shared/presets/schema.ts'), 'utf8');
    writeFileSync(join(distDir, 'plugins/shared/presets/schema.js'), ts.transpileModule(schemaSource, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText);
    symlinkSync(resolve('node_modules'), join(dir, 'node_modules'));
    mkdirSync(join(distDir, 'plugins/admin-api'), { recursive: true });
    mkdirSync(join(distDir, 'plugins/reply'), { recursive: true });
    writeFileSync(join(distDir, 'plugins/admin-api/index.js'), 'export {}\n', 'utf8');
    writeFileSync(join(distDir, 'plugins/reply/index.js'), 'export {}\n', 'utf8');
    writeFileSync(join(distDir, 'plugins/admin-api/package.json'), '{"main":"index.js"}');
    writeFileSync(join(distDir, 'plugins/reply/package.json'), '{"main":"index.js"}');
    mkdirSync(join(dir, 'data/chathub/context-presets'), { recursive: true });
    mkdirSync(join(dir, 'data/chathub/role-presets'), { recursive: true });
    copyFileSync(
      resolve(process.cwd(), 'data/chathub/context-presets/sakiko.yml'),
      join(dir, 'data/chathub/context-presets/sakiko.yml'),
    );
    copyFileSync(
      resolve(process.cwd(), 'data/chathub/role-presets/sakiko.yml'),
      join(dir, 'data/chathub/role-presets/sakiko.yml'),
    );

    const missingClient = spawnSync(process.execPath, [scriptPath, '--config', configPath, '--dist', distDir], {
      cwd: dir,
      encoding: 'utf8',
    });

    expect(missingClient.status).toBe(1);
    expect(missingClient.stderr).toContain('Runtime artifacts are missing');
    expect(missingClient.stderr).toContain('console/index.js');
    expect(missingClient.stderr).toContain('Run: pnpm build');

    mkdirSync(join(distDir, 'console'), { recursive: true });
    writeFileSync(join(distDir, 'console/index.js'), 'export {}\n', 'utf8');
    writeFileSync(join(distDir, 'console/package.json'), '{"name":"@qqbot/console-assets"}', 'utf8');
    mkdirSync(join(distDir, 'console'), { recursive: true });
    writeFileSync(join(distDir, 'console/index.js'), 'export {}\n', 'utf8');
    writeFileSync(join(distDir, 'console/style.css'), 'body{}\n', 'utf8');
    mkdirSync(join(distDir, 'control'), { recursive: true });
    writeFileSync(join(distDir, 'control/main.js'), 'export {}\n', 'utf8');
    mkdirSync(join(distDir, 'tools'), { recursive: true });

    const ok = spawnSync(process.execPath, [scriptPath, '--config', configPath, '--dist', distDir], {
      cwd: dir,
      encoding: 'utf8',
    });

    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain('Runtime artifacts verified: 2 local plugins');

    mkdirSync(join(distDir, 'plugins/memory'), { recursive: true });
    writeFileSync(
      join(distDir, 'plugins/memory/migration.js'),
      'export function runLegacyMemoryMigration() {}\n',
      'utf8',
    );
    rmSync(join(dir, 'data/chathub/context-presets/sakiko.yml'));
    const emptyCatalog = spawnSync(
      process.execPath,
      [scriptPath, '--config', configPath, '--dist', distDir],
      { cwd: dir, encoding: 'utf8' },
    );
    expect(emptyCatalog.status).toBe(2);
    expect(emptyCatalog.stderr).toContain('bundled context preset catalog must not be empty');
  });
});
