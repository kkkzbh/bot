import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const entrypoint = resolve('scripts/runtime/pmhq/pmhq-entrypoint.sh');
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function writeExecutable(path: string, content: string): void {
  writeFileSync(path, content);
  chmodSync(path, 0o755);
}

describe('pmhq container entrypoint', () => {
  it('forwards a container stop to QQ and waits for it to exit on its own', async () => {
    mkdirSync(resolve('.runtime/tmp'), { recursive: true });
    const dir = mkdtempSync(resolve('.runtime/tmp/pmhq-entrypoint-'));
    tempDirs.push(dir);
    // The kernel names a script process after its file, as QQ's binary is named in the image.
    const qqName = `qqtest${process.pid % 100_000}`;
    writeExecutable(join(dir, qqName), `#!/bin/sh
trap 'sleep 1; touch "${dir}/graceful"; exit 0' TERM
touch "${dir}/started"
while :; do sleep 0.1; done
`);
    // Mirrors the image's startup script: no signal handlers, exits once QQ is gone.
    writeExecutable(join(dir, 'startup.sh'), `#!/bin/sh
"${join(dir, qqName)}" &
qq_pid=$!
while kill -0 "$qq_pid" 2>/dev/null; do sleep 0.1; done
exit 1
`);
    const child = spawn(entrypoint, [], {
      env: { ...process.env, PMHQ_STARTUP_SCRIPT: join(dir, 'startup.sh'), PMHQ_QQ_PROCESS_NAME: qqName },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += String(chunk); });
    const exited = new Promise<number | null>((resolveExit) => child.on('exit', (code) => resolveExit(code)));

    const deadline = Date.now() + 5_000;
    while (!existsSync(join(dir, 'started')) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    child.kill('SIGTERM');

    expect(await exited).toBe(0);
    expect(existsSync(join(dir, 'graceful'))).toBe(true);
    expect(output).toMatch(/sending SIGTERM to QQ \(PID \d+\)/);
    expect(output).toMatch(/QQ exited after \d+s\./);
  }, 15_000);
});
