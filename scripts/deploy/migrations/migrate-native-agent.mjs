import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Deployment migration; persisted native config remains owned by ChatLuna. */
export function migrateNativeAgent(config) {
  if (config.computer?.defaultProvider !== 'podman' && !config.computer?.podman) return config;
  const computer = { ...config.computer };
  computer.local = { ...computer.local, enabled: false };
  // Existing configured remote services keep their configuration.
  if (!computer.openTerminal?.baseUrl) {
    computer.openTerminal = {
      enabled: Boolean(computer.podman?.enabled),
      baseUrl: 'http://127.0.0.1:18890',
      apiKey: 'env:OPEN_TERMINAL_API_KEY',
      deploymentMode: 'docker', userIsolation: false,
    };
  }
  if (computer.defaultProvider === 'podman') computer.defaultProvider = 'open-terminal';
  delete computer.podman;
  // The upstream config loader fills its own defaults for native fields.
  return { ...config, computer };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [file] = process.argv.slice(2);
  if (!file) throw new Error('Usage: migrate-native-agent.mjs <config.json>');
  let config;
  try { config = JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') process.exit(0); throw error; }
  const next = migrateNativeAgent(config);
  if (next !== config) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(`${file}.native-pending`, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
    await rename(`${file}.native-pending`, file);
  }
}
