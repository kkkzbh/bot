import { gunzipSync, gzipSync } from 'node:zlib';
import type { Context } from 'koishi';
import type {} from 'koishi-plugin-chatluna/services/chat';
import type {} from './checkpoint-store.js';

const migrationKey = 'qqbot.delivery-native-markers.v1';
const decode = (data: ArrayBuffer | null | undefined): Record<string, any> =>
  data ? JSON.parse(gunzipSync(Buffer.from(data)).toString()) : {};

/** One-time conversion of pending delivery ownership from the retired core patch. */
export async function migrateDeliveryMarkers(ctx: Context) {
  if ((await ctx.database.get('chatluna_meta', { key: migrationKey })).length) return;
  const checkpoints = await ctx.database.get('reply_delivery_checkpoint', {});
  for (const checkpoint of checkpoints) {
    if (checkpoint.state === 'reconciled') continue;
    const rows = await ctx.database.get('chatluna_message', { conversationId: checkpoint.conversationId });
    const [conversation] = await ctx.database.get('chatluna_conversation', { id: checkpoint.conversationId });
    const byId = new Map(rows.map(row => [row.id, row]));
    const chain = [];
    let id = conversation?.latestMessageId;
    const visited = new Set<string>();
    while (id) {
      if (visited.has(id)) throw new Error(`History cycle while migrating delivery ${checkpoint.requestId}.`);
      visited.add(id);
      const row = byId.get(id);
      if (!row) throw new Error(`Missing history row while migrating delivery ${checkpoint.requestId}.`);
      chain.unshift(row);
      id = row.parentId;
    }
    const owned = chain.filter(row => decode(row.response_metadata_binary).chatluna?.requestId === checkpoint.requestId);
    const human = owned.find(row => row.role === 'human');
    const reply = [...owned].reverse().find(row => row.role === 'ai' && !row.tool_calls?.length);
    for (const [row, marker] of [[human, 'qqbot_request_id'], [reply, 'qqbot_delivery_request']] as const) {
      if (!row) continue; // A request interrupted before persistence has no corresponding row.
      const kwargs = decode(row.additional_kwargs_binary);
      kwargs[marker] = checkpoint.requestId;
      await ctx.database.set('chatluna_message', { id: row.id }, {
        additional_kwargs_binary: Uint8Array.from(gzipSync(JSON.stringify(kwargs))).buffer,
      });
    }
  }
  await ctx.database.upsert('chatluna_meta', [{ key: migrationKey, value: '1', updatedAt: new Date() }]);
}
