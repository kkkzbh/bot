import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, normalize, posix, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const PLUGINS_ROOT = resolve(process.cwd(), 'src/plugins');
/** Libraries every plugin may use; they must not depend on any plugin. */
const LIBRARY_ROOTS = ['src/shared', 'src/model-config', 'src/codex-oauth', 'src/copilot-oauth'].map((root) => resolve(process.cwd(), root));
/**
 * ChatLuna's internal module paths are reached only through the adapter in src/shared/chatluna, except
 * from the plugins that extend ChatLuna itself and from its type augmentation.
 */
const CHATLUNA_INTERNAL_OWNERS = ['src/shared/chatluna', 'src/plugins/web-run', 'src/plugins/model-runtime', 'src/types/chatluna.d.ts']
  .map((owner) => resolve(process.cwd(), owner));
/** Service type declarations may name plugin types, but never load plugin code. */
const TYPES_ROOT = resolve(process.cwd(), 'src/types');
const IMPORT_RE = /from ['"](\.{1,2}\/[^'"]+)['"]/g;

function walk(dir: string): string[] {
  const entries = readdirSync(dir);
  const files: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry);
    const stats = statSync(full);
    if (stats.isDirectory()) {
      if (entry === 'client' || entry === 'assets') continue;
      files.push(...walk(full));
      continue;
    }
    if (entry.endsWith('.ts')) files.push(full);
  }
  return files;
}

function pluginNamespace(filePath: string): string {
  const relative = posix.normalize(filePath.replace(`${PLUGINS_ROOT}/`, '').replace(/\\/g, '/'));
  const parts = relative.split('/');
  if (parts[0] === 'triggers') return `triggers/${parts[1] ?? ''}`;
  return parts[0] ?? '';
}

function resolveImportTarget(sourceFile: string, specifier: string): string {
  const base = resolve(sourceFile, '..');
  return normalize(resolve(base, specifier.replace(/\.js$/, '.ts')));
}

describe('plugin structure', () => {
  it('only allows cross-plugin imports through plugin index or shared modules', () => {
    const violations: string[] = [];
    for (const file of walk(PLUGINS_ROOT)) {
      const sourceNamespace = pluginNamespace(file);
      const content = readFileSync(file, 'utf8');
      for (const match of content.matchAll(IMPORT_RE)) {
        const specifier = match[1];
        const target = resolveImportTarget(file, specifier);
        if (!target.startsWith(PLUGINS_ROOT) || !target.endsWith('.ts')) continue;
        const targetNamespace = pluginNamespace(target);
        if (sourceNamespace === targetNamespace) continue;
        if (target.endsWith('/index.ts')) continue;
        violations.push(`${posix.normalize(file.replace(`${PLUGINS_ROOT}/`, '').replace(/\\/g, '/'))} -> ${specifier}`);
      }
    }

    expect(violations).toEqual([]);
  });

  it('keeps libraries independent of plugins', () => {
    const violations: string[] = [];
    for (const file of LIBRARY_ROOTS.flatMap((root) => walk(root))) {
      for (const match of readFileSync(file, 'utf8').matchAll(IMPORT_RE)) {
        if (resolveImportTarget(file, match[1]).startsWith(`${PLUGINS_ROOT}/`)) {
          violations.push(`${posix.normalize(file.replace(`${process.cwd()}/`, ''))} -> ${match[1]}`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('lets service type declarations import plugin types only', () => {
    const violations: string[] = [];
    for (const file of walk(TYPES_ROOT)) {
      const content = readFileSync(file, 'utf8');
      for (const match of content.matchAll(/^import (?!type )[^;]*?from ['"](\.{1,2}\/[^'"]+)['"]/gm)) {
        if (resolveImportTarget(file, match[1]).startsWith(`${PLUGINS_ROOT}/`)) {
          violations.push(`${posix.normalize(file.replace(`${process.cwd()}/`, ''))} -> ${match[1]}`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('reaches ChatLuna internals only through its adapter', () => {
    const violations: string[] = [];
    for (const file of walk(resolve(process.cwd(), 'src'))) {
      if (CHATLUNA_INTERNAL_OWNERS.some((owner) => file === owner || file.startsWith(`${owner}/`))) continue;
      const content = readFileSync(file, 'utf8');
      for (const match of content.matchAll(/['"](koishi-plugin-chatluna\/[^'"]+)['"]/g)) {
        violations.push(`${posix.normalize(file.replace(`${process.cwd()}/`, ''))} -> ${match[1]}`);
      }
    }

    expect(violations).toEqual([]);
  });
});
