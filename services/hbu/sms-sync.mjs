import fs from 'node:fs/promises';
import path from 'node:path';

const READ_WAIT_MS = 25000;
const RETRY_MS = 3000;

// The hub holds each read until a message past the cursor arrives, so sync runs back to back.
export async function syncOnce({ config, state, request = fetch, save }) {
  const response = await request(`${config.readUrl}?after=${state.after}&wait=${READ_WAIT_MS}`, {
    headers: { authorization: `Bearer ${config.readToken}` }, signal: AbortSignal.timeout(READ_WAIT_MS + 10000),
  });
  if (!response.ok) throw Object.assign(new Error('sms_read_failed'), { code: `HTTP_${response.status}` });
  const { messages } = await response.json();
  for (const message of messages) {
    const result = await request(config.localIngestUrl, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: message.text, sender: message.sender, receivedAtMs: message.receivedAtMs }), signal: AbortSignal.timeout(10000) });
    if (!result.ok) throw Object.assign(new Error('local_ingest_failed'), { code: `HTTP_${result.status}` });
    await result.arrayBuffer();
    state.after = message.id;
    state.lastSyncedAt = Date.now();
    await save(state);
    console.log(`[sms-sync] synced id=${message.id}`);
  }
  return messages.length;
}

export async function main(configPath, statePath) {
  const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
  const origin = new URL(config.readUrl);
  if (origin.protocol !== 'https:' || !origin.hostname.endsWith('.ts.net')) throw new Error('SMS reads require Tailnet HTTPS');
  await fs.mkdir(path.dirname(statePath), { recursive: true, mode: 0o700 });
  let state;
  try { state = JSON.parse(await fs.readFile(statePath, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; state = { after: 0 }; }
  const save = async value => {
    await fs.writeFile(`${statePath}.new`, JSON.stringify(value), { mode: 0o600 });
    await fs.rename(`${statePath}.new`, statePath);
  };
  const pause = () => new Promise(resolve => setTimeout(resolve, RETRY_MS));
  while (true) {
    const started = Date.now();
    try {
      const synced = await syncOnce({ config, state, save });
      // An empty answer that came back early means the hub did not hold the read; avoid spinning.
      if (!synced && Date.now() - started < 1000) await pause();
    } catch (error) {
      console.error(`[sms-sync] failed type=${error.name} code=${error.code ?? error.cause?.code ?? 'unknown'}`);
      await pause();
    }
  }
}
