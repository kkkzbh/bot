import { mkdirSync, mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { afterEach } from 'vitest';

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

export function createTemporaryDirectory(prefix: string): string {
  const parent = resolve('.runtime/tmp');
  mkdirSync(parent, { recursive: true });
  const directory = mkdtempSync(join(parent, prefix));
  directories.push(directory);
  return directory;
}
