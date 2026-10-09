import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const ALGORITHM = 'aes-256-gcm';
const AAD = Buffer.from('qqbot/hbu/cas-session/v1', 'utf8');
const FILE_NAME = 'hbu-cas-session.enc';

export class EncryptedCasSessionStore {
  constructor({ stateDirectory, key, mobile }) {
    if (typeof stateDirectory !== 'string' || stateDirectory.length === 0) throw new Error('CAS state directory is required');
    if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('CAS session encryption key must be 32 bytes');
    if (!/^1\d{10}$/.test(mobile)) throw new Error('CAS mobile number is invalid');
    this.file = path.join(stateDirectory, FILE_NAME);
    this.temporaryFile = `${this.file}.new`;
    this.key = Buffer.from(key);
    this.mobile = mobile;
    this.pendingWrite = Promise.resolve();
  }

  async load() {
    let encoded;
    try {
      encoded = await fs.readFile(this.file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return { cookies: [], authenticatedAt: null };
      throw error;
    }
    const envelope = parseJson(encoded, 'Encrypted CAS session envelope');
    if (envelope.version !== 1 || envelope.algorithm !== ALGORITHM) throw new Error('Encrypted CAS session format is unsupported');
    const iv = decode(envelope.iv, 12, 'IV');
    const tag = decode(envelope.tag, 16, 'authentication tag');
    const ciphertext = decode(envelope.ciphertext, null, 'ciphertext');
    let plaintext;
    try {
      const decipher = createDecipheriv(ALGORITHM, this.key, iv);
      decipher.setAAD(AAD);
      decipher.setAuthTag(tag);
      plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch {
      throw new Error('Encrypted CAS session failed authentication');
    }
    const state = parseJson(plaintext.toString('utf8'), 'Decrypted CAS session');
    if (state.version !== 1 || state.mobile !== this.mobile) throw new Error('Encrypted CAS session does not match the configured mobile');
    return validateState(state);
  }

  save(state) {
    const snapshot = validateState(state);
    const write = this.pendingWrite.then(() => this.write(snapshot));
    this.pendingWrite = write.catch(() => {});
    return write;
  }

  async write(state) {
    const plaintext = Buffer.from(JSON.stringify({ version: 1, mobile: this.mobile, ...state }), 'utf8');
    const iv = randomBytes(12);
    const cipher = createCipheriv(ALGORITHM, this.key, iv);
    cipher.setAAD(AAD);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const envelope = {
      version: 1,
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

function validateState(value) {
  if (!value || typeof value !== 'object' || !Array.isArray(value.cookies) || value.cookies.length > 128) {
    throw new Error('CAS session state is invalid');
  }
  const cookies = value.cookies.map((cookie) => {
    if (!cookie || typeof cookie !== 'object' || Array.isArray(cookie)) throw new Error('CAS session cookie is invalid');
    const origin = new URL(cookie.origin);
    if (origin.protocol !== 'https:' || origin.href !== `${origin.origin}/`) throw new Error('CAS session cookie origin is invalid');
    if (typeof cookie.name !== 'string' || !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(cookie.name)) throw new Error('CAS session cookie name is invalid');
    if (typeof cookie.value !== 'string' || cookie.value.length > 4096 || /[\0\r\n;]/.test(cookie.value)) throw new Error('CAS session cookie value is invalid');
    return { origin: origin.origin, name: cookie.name, value: cookie.value };
  });
  const authenticatedAt = value.authenticatedAt === null || value.authenticatedAt === undefined
    ? null
    : new Date(value.authenticatedAt).toISOString();
  return { cookies, authenticatedAt };
}

function decode(value, expectedLength, label) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error(`Encrypted CAS session ${label} is invalid`);
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.toString('base64url') !== value || (expectedLength && bytes.length !== expectedLength)) {
    throw new Error(`Encrypted CAS session ${label} is invalid`);
  }
  return bytes;
}

function parseJson(value, label) {
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(`${label} is invalid JSON`);
  }
}
