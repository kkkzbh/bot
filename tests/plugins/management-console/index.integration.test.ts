import { createRequire } from 'node:module';
import { once } from 'node:events';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import * as managementConsole from '../../../src/plugins/management-console/index.js';
import { createTemporaryDirectory } from '../../support/temporary-directory.js';

const require = createRequire(import.meta.url);
const { Context } = require('koishi');
const { default: Server } = require('@koishijs/plugin-server');
const { default: Console } = require('@koishijs/plugin-console');

it('serves the linked management-console package script and styles through native Console', async () => {
  const directory = createTemporaryDirectory('management-console-');
  const pluginDir = join(directory, 'dist/plugins/management-console');
  const clientDir = join(pluginDir, 'client');
  mkdirSync(clientDir, { recursive: true });
  mkdirSync(join(directory, 'node_modules/@qqbot'), { recursive: true });
  symlinkSync(pluginDir, join(directory, 'node_modules/@qqbot/koishi-plugin-management-console'), 'dir');
  writeFileSync(join(clientDir, 'index.js'), 'import { ref } from "vue";export default () => ref("console");');
  const css = '.console { color: purple; }';
  writeFileSync(join(clientDir, 'style.css'), css);

  const app = new Context();
  app.baseDir = directory;
  app.plugin(Server, { host: '127.0.0.1', port: 0 });
  app.plugin(Console, { uiPath: '/console', apiPath: '/console/status', devMode: false, open: false });
  app.plugin(managementConsole);
  try {
    await app.start();
    await app.lifecycle.flush();
    const listening = once(app.server._http, 'listening');
    app.server._http.listen(0, '127.0.0.1');
    await listening;
    const origin = `http://127.0.0.1:${app.server._http.address().port}`;
    const entries = Object.entries(app.console.entries) as Array<[string, { files: string }]>;
    expect(entries).toHaveLength(1);
    const [key, entry] = entries[0];
    const files = app.console.resolveEntry(entry.files, key);
    expect(files).toHaveLength(2);
    const [script, styles] = await Promise.all(files.map((file: string) => fetch(`${origin}${file}`)));
    expect(script.status).toBe(200);
    expect(script.headers.get('content-type')).toContain('javascript');
    expect(await script.text()).toBe('import { ref } from "../vue.js";export default () => ref("console");');
    expect(styles.status).toBe(200);
    expect(styles.headers.get('content-type')).toContain('css');
    expect(await styles.text()).toBe(css);
  } finally {
    await app.stop();
  }
});
