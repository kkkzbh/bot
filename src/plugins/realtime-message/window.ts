import { createHash } from 'node:crypto';
import { HumanMessage } from '@langchain/core/messages';
import type { RealtimeWindowService, RealtimeWindowItem } from '../../types/realtime-window.js';
import { createKeyedStrandRunner } from '../../shared/outbound/strand.js';
import { buildGroupScopeKey, isRealtimeEntryFromSession, realtimeMessageCache } from './cache.js';
import { buildRealtimeMessageContent, toRealtimeHistoryMessage } from './media.js';
import type { Session } from 'koishi';

export function createRealtimeWindow(
  tokenBudget: number,
  enabled: (session: Session) => Promise<boolean>,
): RealtimeWindowService {
  const strand = createKeyedStrandRunner();
  return {
    async consume({ session, budget, count, persist }) {
      const scope = buildGroupScopeKey(session);
      if (!scope) return;
      await strand.run(scope, async () => {
        if (!await enabled(session)) { realtimeMessageCache.clearGroup(scope); return; }
        const pending = realtimeMessageCache.get(scope);
        const triggerIndex = pending.findIndex((entry) => isRealtimeEntryFromSession(entry, session));
        const snapshot = triggerIndex < 0 ? pending : pending.slice(0, triggerIndex + 1);
        const candidates = snapshot.filter((entry) => !isRealtimeEntryFromSession(entry, session));
        const limit = Math.min(tokenBudget, budget);
        const selected: RealtimeWindowItem[] = [];
        let used = 0;
        for (const entry of [...candidates].reverse()) {
          const id = 'group:' + createHash('sha256').update(JSON.stringify([
            scope, entry.messageId ?? [entry.userId, entry.capturedAt, entry.text, entry.imageUrls],
          ])).digest('hex');
          let message = toRealtimeHistoryMessage(entry, {
            content: buildRealtimeMessageContent(entry) ?? '',
          });
          const stamp = `[group_context time=${new Date(entry.capturedAt).toISOString()}] `;
          if (typeof message.content === 'string') message.content = stamp + message.content;
          else message.content = [{ type: 'text', text: stamp }, ...message.content];
          message.id = id;
          let tokens = await count(message);
          let original: string | undefined;
          if (used + tokens > limit) {
            if (selected.length) break;
            original = JSON.stringify(message.content);
            const ref = createHash('sha256').update(original).digest('hex');
            const text = typeof message.content === 'string' ? message.content
              : message.content.flatMap((part) => part.type === 'text' && typeof part.text === 'string' ? [part.text] : []).join(' ');
            const marker = `\n[群聊消息超出窗口，以下保留文字摘录；完整内容含附件信息已存档，可用 qqbot_read_artifact 读取 ${ref}]\n`;
            let low = 0, high = text.length;
            while (low < high) {
              const mid = Math.ceil((low + high) / 2);
              if (await count(new HumanMessage(marker + text.slice(0, mid))) <= limit) low = mid;
              else high = mid - 1;
            }
            message = new HumanMessage({ id, content: marker + text.slice(0, low) });
            tokens = await count(message);
            if (tokens > limit) throw new Error('The current input leaves insufficient budget for the group window.');
          }
          selected.unshift({ id, message, tokens, ...(original ? { original } : {}) });
          used += tokens;
        }
        // The snapshot is the rolling window at activation. Older overflow expires;
        // entries arriving during persistence stay pending for the next activation.
        await persist(selected);
        realtimeMessageCache.acknowledge(scope, snapshot);
      });
    },
  };
}
