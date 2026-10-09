import { createCipheriv } from 'node:crypto';

const LOGIN_KEY = Buffer.from('wrdvpnisawesome!', 'utf8');
const LOGIN_IV = Buffer.from('wrdvpnisawesome!', 'utf8');

export function encryptCfb(text, key = LOGIN_KEY, iv = LOGIN_IV) {
  const originalLength = text.length;
  const remainder = text.length % 16;
  const paddedText = remainder === 0 ? text : text + '0'.repeat(16 - remainder);
  const padded = Buffer.from(paddedText, 'utf8');

  const cipher = createCipheriv('aes-128-cfb', key, iv);
  const ciphertext = Buffer.concat([cipher.update(padded), cipher.final()]);
  return iv.toString('hex') + ciphertext.subarray(0, originalLength).toString('hex');
}

export function encryptPassword(password) {
  return encryptCfb(password);
}

export function encryptWebVpnHost(host, key, iv) {
  const keyBuffer = Buffer.from(key, 'utf8');
  const ivBuffer = Buffer.from(iv, 'utf8');
  if (keyBuffer.length !== 16 || ivBuffer.length !== 16) {
    throw new Error('WebVPN returned an invalid URL-encryption key');
  }
  return encryptCfb(host, keyBuffer, ivBuffer);
}
