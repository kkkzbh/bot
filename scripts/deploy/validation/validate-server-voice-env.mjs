#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function parseEnv(content) {
  const env = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const matched = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!matched) continue;
    env[matched[1]] = matched[2];
  }
  return env;
}

function fail(message) {
  console.error(`[voice-env] ${message}`);
  process.exit(1);
}

const envPath = process.argv[2];
if (!envPath) {
  fail('usage: node scripts/deploy/validation/validate-server-voice-env.mjs <env-file>');
}

const content = readFileSync(resolve(envPath), 'utf8');
const env = parseEnv(content);
// Plugin enablement is validated by the reply plugin at startup.
// This offline check validates only the deployment endpoints and their credentials.
function validateEndpoint(name) {
  const baseUrlKey = `QQ_VOICE_${name}_BASE_URL`;
  const apiKeyKey = `QQ_VOICE_${name}_API_KEY`;
  const baseUrl = String(env[baseUrlKey] ?? '').trim();
  const apiKey = String(env[apiKeyKey] ?? '').trim();
  if (!baseUrl && !apiKey) return;
  if (!baseUrl) fail(`${apiKeyKey} is set but ${baseUrlKey} is empty.`);
  if (!apiKey) fail(`${baseUrlKey} is set but ${apiKeyKey} is empty.`);

  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    fail(`${baseUrlKey} must be a valid HTTP(S) endpoint.`);
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    fail(`${baseUrlKey} must be an HTTP(S) endpoint without URL credentials.`);
  }
}

validateEndpoint('TTS');
validateEndpoint('ASR');
