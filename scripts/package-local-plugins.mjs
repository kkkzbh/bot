import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const dist = process.argv[2];
if (!dist) throw new Error('Expected runtime output directory.');
const { dependencies } = JSON.parse(readFileSync('package.json', 'utf8'));
for (const [name, target] of Object.entries(dependencies)) {
  if (!name.startsWith('@qqbot/koishi-plugin-')) continue;
  if (!target.startsWith('link:dist/plugins/')) throw new Error(`Invalid local plugin target: ${name}`);
  const directory = resolve(dist, target.slice('link:dist/'.length));
  writeFileSync(resolve(directory, 'package.json'), JSON.stringify({
    name, version: '0.1.0', private: true, main: 'index.js',
    keywords: ['koishi', 'plugin'], peerDependencies: { koishi: '^4.18.11' },
  }) + '\n');
}
