import fs from 'node:fs/promises';
import { SmsStore, createSmsServer, deliverWebVpnSms } from '../../../services/hbu/sms-hub.mjs';
const config = JSON.parse(await fs.readFile(process.argv[2], 'utf8'));
const store = new SmsStore(process.argv[3]);
for (const [mode, port, token] of [['ingest', 19460, config.ingestToken], ['read', 19461, config.readToken]]) {
  const server = createSmsServer({ store, mode, token });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
}
console.log('[sms-hub] ready');
while (true) {
  try { store.prune(); await deliverWebVpnSms({ store, ...config }); }
  catch (error) { console.error(`[sms-hub] delivery failed type=${error.name} code=${error.code ?? error.cause?.code ?? 'unknown'}`); }
  await new Promise(resolve => setTimeout(resolve, 3000));
}
