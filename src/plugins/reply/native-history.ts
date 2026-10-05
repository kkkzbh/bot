import '../../shared/chatluna-init.js';
const { KoishiChatMessageHistory } = require('koishi-plugin-chatluna/llm-core/memory/message') as typeof import('koishi-plugin-chatluna/llm-core/memory/message');
import { gzipSync } from 'node:zlib';
import type { Context } from 'koishi';
import type { ChatLunaService } from 'koishi-plugin-chatluna/services/chat';

/** Reconcile only the delivered assistant row; ChatLuna owns the conversation. */
export async function reconcileNativeHistory(ctx: Context, room: Record<string, unknown>, text: string) {
  const service = ctx.get('chatluna') as ChatLunaService;
  const id = String(room.conversationId);
  const requestId = String(room.requestId);
  return service.conversationRuntime.withConversationLock(id, async () => {
    const [conversation] = await ctx.database.get('chatluna_conversation', { id });
    if (!conversation) return { requestBoundaryFound: false };
    const history = new KoishiChatMessageHistory(ctx, id, 10000, service);
    await history.loadConversation();
    const messages = await history.getMessages();
    const start = messages.findIndex(m => m.additional_kwargs.qqbot_request_id === requestId);
    if (start < 0) return { requestBoundaryFound: false };
    const end = messages.findIndex((m, i) => i > start && Boolean(m.additional_kwargs.qqbot_request_id));
    const turn = messages.slice(start, end < 0 ? undefined : end);
    const reply = [...turn].reverse().find(m => m.additional_kwargs.qqbot_delivery_request === requestId);
    if (!reply) return { requestBoundaryFound: true };
    const meta = reply.response_metadata.chatluna as { recordId: string };
    const deliveredContent = text || '[本轮没有确认送达的回复。]';
    if (reply.content === deliveredContent) return { requestBoundaryFound: true };
    reply.content = deliveredContent;
    const bytes = gzipSync(JSON.stringify(reply.content));
    await ctx.database.set('chatluna_message', { id: meta.recordId }, {
      content: Uint8Array.from(bytes).buffer,
    });
    await ctx.database.set('chatluna_conversation', { id }, {
      updatedAt: new Date(Math.max(Date.now(), new Date(conversation.updatedAt).getTime() + 1)),
    });
    return { requestBoundaryFound: true };
  });
}
