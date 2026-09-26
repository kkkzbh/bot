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
  fail('usage: node scripts/validate-server-voice-env.mjs <env-file>');
}

const content = readFileSync(resolve(envPath), 'utf8');
const env = parseEnv(content);
const ttsBaseUrl = String(env.QQ_VOICE_TTS_BASE_URL ?? '').trim();
const ttsApiKey = String(env.QQ_VOICE_TTS_API_KEY ?? '').trim();

// Plugin enablement is validated by the reply plugin at startup.
// This offline check validates only the deployment endpoint and its credentials.
if (!ttsBaseUrl && !ttsApiKey) {
  process.exit(0);
}

if (!ttsBaseUrl) {
  fail('QQ_VOICE_TTS_API_KEY is set but QQ_VOICE_TTS_BASE_URL is empty.');
}

if (!ttsApiKey) {
  fail('QQ_VOICE_TTS_BASE_URL is set but QQ_VOICE_TTS_API_KEY is empty.');
}

try {
  const url = new URL(ttsBaseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    fail('QQ_VOICE_TTS_BASE_URL must be an HTTP(S) endpoint without URL credentials.');
  }
} catch {
  fail('QQ_VOICE_TTS_BASE_URL must be a valid HTTP(S) endpoint.');
}
