import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const ALGORITHM = 'aes-256-gcm';
const AUTH_TAG_BYTES = 16;
const IV_BYTES = 12;
const KEY_BYTES = 32;
const STATE_VERSION = 1;
const AAD = Buffer.from('qqbot/hbu/session-state/v1', 'utf8');

export class EncryptedSessionStore {
  constructor({ stateDirectory, key, username }) {
    if (typeof stateDirectory !== 'string' || stateDirectory.length === 0) {
      throw new Error('Session state directory is required');
    }
    if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) {
      throw new Error(`Session encryption key must be ${KEY_BYTES} bytes`);
    }
    if (typeof username !== 'string' || username.length === 0) {
      throw new Error('Session username is required');
    }
    this.file = path.join(stateDirectory, 'hbu-session.enc');
    this.temporaryFile = `${this.file}.new`;
    this.key = Buffer.from(key);
    this.username = username;
    this.pendingWrite = Promise.resolve();
  }

  async load() {
    let encoded;
    try {
      encoded = await fs.readFile(this.file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }

    const envelope = parseJson(encoded, 'Encrypted session envelope');
    if (envelope.version !== STATE_VERSION || envelope.algorithm !== ALGORITHM) {
      throw new Error('Encrypted session envelope has an unsupported format');
    }
    const iv = decodeBase64Url(envelope.iv, 'session IV', IV_BYTES);
    const tag = decodeBase64Url(envelope.tag, 'session authentication tag', AUTH_TAG_BYTES);
    const ciphertext = decodeBase64Url(envelope.ciphertext, 'session ciphertext');

    let plaintext;
    try {
      const decipher = createDecipheriv(ALGORITHM, this.key, iv);
      decipher.setAAD(AAD);
      decipher.setAuthTag(tag);
      plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch {
      throw new Error('Encrypted session state failed authentication');
    }

    const state = parseJson(plaintext.toString('utf8'), 'Decrypted session state');
    if (state.version !== STATE_VERSION || state.username !== this.username) {
      throw new Error('Encrypted session state does not match the configured account');
    }
    return validateCookieEntries(state.cookies);
  }

  save(cookies) {
    const snapshot = validateCookieEntries(cookies);
    const write = this.pendingWrite.then(() => this.write(snapshot));
    this.pendingWrite = write.catch(() => {});
    return write;
  }

  async write(cookies) {
    const plaintext = Buffer.from(JSON.stringify({
      version: STATE_VERSION,
      username: this.username,
      cookies,
      savedAt: new Date().toISOString(),
    }), 'utf8');
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.key, iv);
    cipher.setAAD(AAD);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const envelope = {
      version: STATE_VERSION,
      algorithm: ALGORITHM,
      iv: iv.toString('base64url'),
      tag: cipher.getAuthTag().toString('base64url'),
      ciphertext: ciphertext.toString('base64url'),
    };

    await fs.rm(this.temporaryFile, { force: true });
    try {
      const handle = await fs.open(this.temporaryFile, 'wx', 0o600);
      try {
        await handle.writeFile(`${JSON.stringify(envelope)}\n`, 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      await fs.rename(this.temporaryFile, this.file);
    } finally {
      await fs.rm(this.temporaryFile, { force: true });
    }
  }
}

function validateCookieEntries(value) {
  if (!Array.isArray(value) || value.length > 128) {
    throw new Error('Session cookies must be a bounded array');
  }
  return value.map((entry) => {
    if (!Array.isArray(entry) || entry.length !== 2) {
      throw new Error('Session cookie entry is invalid');
    }
    const [name, cookieValue] = entry;
    if (typeof name !== 'string' || !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) {
      throw new Error('Session cookie name is invalid');
    }
    if (typeof cookieValue !== 'string' || cookieValue.length > 4096 || /[\0\r\n;]/.test(cookieValue)) {
      throw new Error('Session cookie value is invalid');
    }
    return [name, cookieValue];
  });
}

function decodeBase64Url(value, label, expectedLength) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error(`Encrypted ${label} is invalid`);
  }
  const decoded = Buffer.from(value, 'base64url');
  if (decoded.toString('base64url') !== value || (expectedLength && decoded.length !== expectedLength)) {
    throw new Error(`Encrypted ${label} is invalid`);
  }
  return decoded;
}

function parseJson(value, label) {
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(`${label} is invalid JSON`);
  }
}
