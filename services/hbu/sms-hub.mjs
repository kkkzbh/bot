import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { parseHbuSms } from './sms-routing.mjs';

const MAX_READ_WAIT_MS = 30000;

export class SmsStore {
  constructor(filename) {
    this.waiters = new Set();
    this.db = new DatabaseSync(filename);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, sender TEXT,
        receivedAtMs INTEGER NOT NULL, deliveredAtMs INTEGER,
        challengeId TEXT, attempts INTEGER NOT NULL DEFAULT 0, lastHttpStatus INTEGER);
      CREATE INDEX IF NOT EXISTS received ON messages(receivedAtMs);`);
  }
  ingest({ text, sender }, now = Date.now()) {
    if (typeof text !== 'string' || !text.trim() || [...text].length > 4096
      || (sender != null && (typeof sender !== 'string' || sender.length > 200))) {
      throw Object.assign(new Error('invalid_message'), { status: 400 });
    }
    const duplicate = this.db.prepare('SELECT id FROM messages WHERE text=? AND sender IS ? AND receivedAtMs>=? ORDER BY id DESC LIMIT 1')
      .get(text, sender ?? null, now - 120000);
    if (duplicate) return { id: duplicate.id, duplicate: true };
    const result = this.db.prepare('INSERT INTO messages(text,sender,receivedAtMs) VALUES(?,?,?)').run(text, sender ?? null, now);
    for (const wake of this.waiters) wake();
    return { id: Number(result.lastInsertRowid), duplicate: false };
  }
  list(after = 0) {
    return this.db.prepare('SELECT id,text,sender,receivedAtMs FROM messages WHERE id>? ORDER BY id LIMIT 100').all(after);
  }
  // Resolves as soon as a message past the cursor exists, or with an empty list after timeoutMs.
  wait(after, timeoutMs) {
    const ready = this.list(after);
    if (ready.length || timeoutMs <= 0) return Promise.resolve(ready);
    return new Promise(resolve => {
      const wake = () => { clearTimeout(timer); this.waiters.delete(wake); resolve(this.list(after)); };
      const timer = setTimeout(wake, timeoutMs);
      this.waiters.add(wake);
    });
  }
  pending(challenge, now = Date.now()) {
    if (!Number.isSafeInteger(challenge.requestedAt)) throw new Error('SMS challenge requires request timestamp');
    return this.db.prepare(`SELECT * FROM messages WHERE deliveredAtMs IS NULL
      AND receivedAtMs>=? AND receivedAtMs<=? AND (challengeId IS NOT ? OR attempts<3)
      ORDER BY id DESC`).all(Math.max(challenge.requestedAt, now - 300000), now, challenge.id)
      .find(m => parseHbuSms(m.text)?.destination === 'webvpn');
  }
  attempt(id, challengeId) {
    this.db.prepare('UPDATE messages SET attempts=CASE WHEN challengeId IS ? THEN attempts+1 ELSE 1 END,challengeId=? WHERE id=?').run(challengeId, challengeId, id);
  }
  finish(id, status, now = Date.now()) {
    this.db.prepare('UPDATE messages SET lastHttpStatus=?,deliveredAtMs=? WHERE id=?').run(status, status === 200 ? now : null, id);
  }
  prune(now = Date.now()) { this.db.prepare('DELETE FROM messages WHERE receivedAtMs<?').run(now - 30 * 86400000); }
  close() { this.db.close(); }
}

function authorized(provided, expected) {
  const a = Buffer.from(provided ?? ''), b = Buffer.from(expected);
  return b.length >= 32 && a.length === b.length && timingSafeEqual(a, b);
}
function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

// Separate listeners make message reads unreachable through the public tunnel.
export function createSmsServer({ store, token, mode }) {
  if (!['ingest', 'read'].includes(mode) || token.length < 32) throw new Error('invalid_sms_server_config');
  const server = createServer({ requestTimeout: 10000, headersTimeout: 10000, maxHeaderSize: 4096 }, async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const known = mode === 'ingest' ? url.pathname === '/ingest' : url.pathname === '/messages';
      if (!known) return json(res, 404, { error: 'not_found' });
      const provided = mode === 'ingest' ? url.searchParams.get('token') : req.headers.authorization?.replace(/^Bearer /, '');
      if (!authorized(provided, token)) return json(res, 403, { error: 'unauthorized' });
      if (mode === 'read' && req.method === 'GET') {
        const after = Number(url.searchParams.get('after') ?? '0');
        const wait = Number(url.searchParams.get('wait') ?? '0');
        if (!Number.isSafeInteger(after) || after < 0) return json(res, 400, { error: 'invalid_cursor' });
        if (!Number.isSafeInteger(wait) || wait < 0) return json(res, 400, { error: 'invalid_wait' });
        return json(res, 200, { messages: await store.wait(after, Math.min(wait, MAX_READ_WAIT_MS)) });
      }
      if (mode !== 'ingest' || req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' });
      if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) return json(res, 415, { error: 'json_required' });
      const chunks = []; let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        if (length > 16384) { json(res, 413, { error: 'message_too_large' }); return; }
        chunks.push(chunk);
      }
      let payload;
      try { payload = JSON.parse(Buffer.concat(chunks).toString()); }
      catch { return json(res, 400, { error: 'invalid_json' }); }
      if (!payload || typeof payload !== 'object') return json(res, 400, { error: 'invalid_message' });
      const result = store.ingest(payload);
      json(res, 200, { ok: true, ...result });
      console.log(`[sms-hub] received id=${result.id} duplicate=${result.duplicate}`);
    } catch (error) {
      console.error(`[sms-hub] request failed type=${error.name} code=${error.code ?? 'unknown'}`);
      if (!res.headersSent) json(res, error.status ?? 500, { error: error.status === 400 ? 'invalid_message' : 'storage_failed' });
      else res.destroy();
    }
  });
  // Held reads stay idle for up to MAX_READ_WAIT_MS before answering.
  server.setTimeout(mode === 'read' ? MAX_READ_WAIT_MS + 10000 : 10000, socket => socket.destroy());
  return server;
}

export async function deliverWebVpnSms({ store, agentOrigin, callbackUrl, request = fetch, now = Date.now() }) {
  const response = await request(`${agentOrigin}/api/status`, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw Object.assign(new Error('agent_status_failed'), { code: `HTTP_${response.status}` });
  const { phase, challenge } = await response.json();
  if (phase !== 'challenge' || challenge?.type !== 'sms_code') return;
  const message = store.pending(challenge, now);
  if (!message) return;
  store.attempt(message.id, challenge.id);
  const result = await request(callbackUrl, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: message.text }), signal: AbortSignal.timeout(30000) });
  await result.arrayBuffer();
  store.finish(message.id, result.status, now);
  console.log(`[sms-hub] webvpn delivery id=${message.id} httpStatus=${result.status}`);
}
