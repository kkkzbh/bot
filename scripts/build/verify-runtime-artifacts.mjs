#!/usr/bin/env node
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  statSync,
} from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
let ContextPresetDefinitionV1Schema, RolePresetDefinitionV1Schema;
import YAML from 'yaml';
import { pathToFileURL } from 'node:url';

function parseArgs(argv) {
  const options = {
    config: 'koishi.yml',
    dist: 'dist',
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--config') {
      options.config = argv[++index];
      continue;
    }
    if (arg === '--dist') {
      options.dist = argv[++index];
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }

  if (!options.config || !options.dist) {
    throw new Error('usage: verify-runtime-artifacts.mjs [--config koishi.yml] [--dist dist]');
  }

  return options;
}

function resolveFromRoot(rootDir, pathValue) {
  return isAbsolute(pathValue) ? pathValue : resolve(rootDir, pathValue);
}

function collectLocalPluginSpecs(value, specs = new Set()) {
  if (Array.isArray(value)) {
    for (const item of value) collectLocalPluginSpecs(item, specs);
    return specs;
  }

  if (!value || typeof value !== 'object') return specs;

  for (const [key, child] of Object.entries(value)) {
    if (key.replace(/^~/, '').startsWith('@qqbot/')) {
      specs.add(key);
    }
    collectLocalPluginSpecs(child, specs);
  }

  return specs;
}

function fileExists(filePath) {
  try {
    return existsSync(filePath) && statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function directoryHasFile(dirPath, pattern) {
  try {
    return readdirSync(dirPath).some((name) => pattern.test(name) && fileExists(join(dirPath, name)));
  } catch {
    return false;
  }
}

function artifactPathForSpec(distDir, spec) {
  const name = spec.replace(/^~/, '').split(':')[0].replace('@qqbot/', '@qqbot/koishi-plugin-');
  const { dependencies } = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));
  const target = dependencies[name];
  if (!target?.startsWith('link:dist/plugins/')) throw new Error(`Missing local plugin package: ${name}`);
  const relativePath = target.slice('link:dist/'.length);
  return join(distDir, relativePath, 'index.js');
}

function validatePresetCatalog(dirPath, schema, label) {
  const info = lstatSync(dirPath);
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new Error(`${label} must be a real directory: ${dirPath}`);
  }
  const names = readdirSync(dirPath).sort();
  if (names.length === 0) throw new Error(`${label} must not be empty: ${dirPath}`);
  const ids = new Set();
  for (const name of names) {
    if (!/\.ya?ml$/i.test(name)) {
      throw new Error(`${label} contains an unsupported entry: ${name}`);
    }
    const definition = schema.parse(YAML.parse(readFileSync(join(dirPath, name), 'utf8')));
    if (name !== `${definition.id}.yml`) {
      throw new Error(`${label} filename must match id ${definition.id}: ${name}`);
    }
    if (ids.has(definition.id)) throw new Error(`Duplicate ${label} id: ${definition.id}`);
    ids.add(definition.id);
  }
}

async function main() {
  const rootDir = process.cwd();
  const options = parseArgs(process.argv.slice(2));
  const configPath = resolveFromRoot(rootDir, options.config);
  const distDir = resolveFromRoot(rootDir, options.dist);
  const config = YAML.parse(readFileSync(configPath, 'utf8'));
  const specs = [...collectLocalPluginSpecs(config)].sort();

  if (specs.length === 0) {
    throw new Error(`no @qqbot plugin entries found in ${configPath}`);
  }

  const missing = [];

  for (const spec of specs) {
    const artifactPath = artifactPathForSpec(distDir, spec);
    if (!fileExists(artifactPath)) {
      missing.push(artifactPath);
    }
    const manifestPath = join(artifactPath, '..', 'package.json');
    if (!fileExists(manifestPath)) missing.push(manifestPath);
  }

  const pluginNames = new Set(specs.map((spec) => spec.replace(/^~/, '').split(':')[0]));
  if (pluginNames.has('@qqbot/management-console')) {
    const clientDir = join(dirname(artifactPathForSpec(distDir, '@qqbot/management-console')), 'client');
    for (const assetPath of [join(clientDir, 'index.js'), join(clientDir, 'style.css')]) {
      if (!fileExists(assetPath)) {
        missing.push(assetPath);
      }
    }
  }
  if (pluginNames.has('@qqbot/admin-api') && !fileExists(join(distDir, 'control/main.js'))) {
    missing.push(join(distDir, 'control/main.js'));
  }

  if (missing.length > 0) {
    console.error('[error] Runtime artifacts are missing:');
    for (const filePath of missing) {
      console.error(`[error] - ${filePath}`);
    }
    console.error('[error] Run: pnpm build');
    process.exit(1);
  }

  ({ ContextPresetDefinitionV1Schema, RolePresetDefinitionV1Schema } = await import(pathToFileURL(join(distDir, 'plugins/shared/presets/schema.js')).href));
  validatePresetCatalog(
    join(rootDir, 'data/chathub/role-presets'),
    RolePresetDefinitionV1Schema,
    'bundled role preset catalog',
  );
  validatePresetCatalog(
    join(rootDir, 'data/chathub/context-presets'),
    ContextPresetDefinitionV1Schema,
    'bundled context preset catalog',
  );

  console.log(`[info] Runtime artifacts verified: ${specs.length} local plugins from ${configPath}`);
}

try {
  await main();
} catch (error) {
  console.error(`[error] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}
