import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
/** `from '…'` 或 `import '…'`、`import('…')`；前面紧跟引号或字母的（例如字符串 `'import'`）不算。 */
const IMPORT_RE = /(?<![\w'"])(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g;

function sourceFiles(dir: string): string[] {
    const files: string[] = [];
    for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) {
            if (entry === 'client') {
                continue;
            }
            files.push(...sourceFiles(full));
        } else if (entry.endsWith('.ts')) {
            files.push(full);
        }
    }
    return files;
}

/** Every import of `root` that `allowed` rejects, as `file -> specifier`. */
function violations(
    root: string,
    allowed: (specifier: string, target: string | null) => boolean,
): string[] {
    const found: string[] = [];
    for (const file of sourceFiles(resolve(ROOT, root))) {
        for (const match of readFileSync(file, 'utf8').matchAll(IMPORT_RE)) {
            const specifier = match[1]!;
            const target = specifier.startsWith('.')
                ? relative(ROOT, resolve(file, '..', specifier))
                : null;
            if (!allowed(specifier, target)) {
                found.push(`${relative(ROOT, file)} -> ${specifier}`);
            }
        }
    }
    return found;
}

describe('outer loop boundaries', () => {
    it('keeps src/core free of frameworks, hosts and the Koishi application', () => {
        expect(
            violations('src/core', (specifier, target) => {
                if (target) {
                    return target.startsWith('src/core/');
                }
                return specifier.startsWith('node:') || specifier === 'zod/v4';
            }),
        ).toEqual([]);
    });

    it('lets src/host depend only on core and its own runtime libraries', () => {
        expect(
            violations('src/host', (specifier, target) => {
                if (target) {
                    return target.startsWith('src/core/') || target.startsWith('src/host/');
                }
                return (
                    specifier.startsWith('node:') || specifier === 'zod/v4' || specifier === 'yaml'
                );
            }),
        ).toEqual([]);
    });
});
