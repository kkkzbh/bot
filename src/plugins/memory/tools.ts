import { DynamicStructuredTool } from '@langchain/core/tools';
import type { Session } from 'koishi';
import { z } from 'zod';
import { resolveReplyQueueKey } from '../../shared/outbound/index.js';
import { resolveSessionDisplayName } from '../../shared/session/index.js';
import { conversationLabel, type MemoryAccess } from './access.js';
import { FACT_CATEGORIES } from './extraction.js';
import type { MemoryStore } from './store.js';

export const MEMORY_TOOL_NAMES = ['memory_search', 'chat_log_search', 'memory_remember', 'memory_forget'] as const;

const WITHHELD = '本人私聊中的内容，不能在群里使用；不要猜测话题，需要时提议私聊继续';

function date(at: number): string {
  const value = new Date(at);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())} ${pad(value.getHours())}:${pad(value.getMinutes())}`;
}

async function accessFor(store: MemoryStore, session: Session): Promise<MemoryAccess> {
  const conversationKey = resolveReplyQueueKey(session);
  if (session.platform !== 'onebot' || !conversationKey || !session.userId) throw new Error('Memory is only available in QQ conversations.');
  return store.access({ conversationKey, isDirect: !!session.isDirect, requesterKey: `${session.platform}:${session.userId}` });
}

type ToolConfig = { configurable?: { session?: Session } } | undefined;

function sessionOf(config: ToolConfig): Session {
  const session = config?.configurable?.session;
  if (!session) throw new Error('This tool needs the current QQ session.');
  return session;
}

export function createMemoryTools(store: MemoryStore): Record<(typeof MEMORY_TOOL_NAMES)[number], { description: string; create: () => DynamicStructuredTool }> {
  return {
    memory_search: {
      description: 'Search long-term memory: facts about a person and summaries of past conversations.',
      create: () => new DynamicStructuredTool({
        name: 'memory_search',
        description: 'Search long-term memory about the people in this conversation: facts about a person and summaries of past conversations they took part in. Use it when the injected memory is not enough, for example when someone asks whether you remember something.',
        schema: z.object({
          query: z.string().trim().min(1).max(200).describe('What to look for, in natural language.'),
          speaker_id: z.string().regex(/^\d+$/).optional().describe('Whose facts to search; defaults to the current speaker.'),
        }),
        func: async ({ query, speaker_id }, _manager, config) => {
          const session = sessionOf(config as ToolConfig);
          const access = await accessFor(store, session);
          const subject = speaker_id ? `${session.platform}:${speaker_id}` : access.requesterKey;
          const { vector } = await store.embedQuery(query);
          const [facts, episodes] = await Promise.all([
            store.searchFacts(access, [subject], query, vector, { limit: 8, minScore: 0.3 }),
            store.searchEpisodes(access, query, vector, { limit: 4, minScore: 0.35 }),
          ]);
          return JSON.stringify({
            facts: facts.map((entry) => entry.visibility === 'content'
              ? { id: `F${entry.item.id}`, content: entry.item.content, since: date(entry.item.validFrom) }
              : { withheld: WITHHELD, since: date(entry.item.validFrom) }),
            episodes: episodes.map((entry) => entry.visibility === 'content'
              ? { summary: entry.item.summary, date: date(entry.item.endAt), where: conversationLabel(entry.item.conversationKey, access) }
              : { withheld: WITHHELD, date: date(entry.item.endAt) }),
          });
        },
      }),
    },
    chat_log_search: {
      description: 'Search the original chat messages of the last 30 days.',
      create: () => new DynamicStructuredTool({
        name: 'chat_log_search',
        description: 'Search the original wording of recent chat messages: everything in this conversation, and elsewhere only the current speaker\'s own messages and your replies to them. Use it for exact details such as links, numbers, dates or who said what.',
        schema: z.object({
          query: z.string().trim().max(200).optional().describe('Keywords; omit to list the latest messages.'),
          speaker_id: z.string().regex(/^\d+$/).optional().describe('Only messages from this speaker.'),
          days: z.number().int().min(1).max(30).default(7).describe('How many days back to search.'),
        }),
        func: async ({ query, speaker_id, days }, _manager, config) => {
          const session = sessionOf(config as ToolConfig);
          const access = await accessFor(store, session);
          const hits = await store.searchLog(access, { query, speakerKey: speaker_id ? `${session.platform}:${speaker_id}` : undefined, days, limit: 20 });
          return JSON.stringify(hits.sort((a, b) => a.item.at - b.item.at).map((hit) => {
            const where = conversationLabel(hit.item.conversationKey, access);
            if (hit.visibility === 'withheld') return { at: date(hit.item.at), where, withheld: WITHHELD };
            const who = hit.item.fromBot ? 'bot' : `${hit.item.senderName}(${hit.item.senderKey.slice(hit.item.senderKey.indexOf(':') + 1)})`;
            return {
              at: date(hit.item.at), where, from: who, text: hit.item.text,
              ...(hit.unreviewed ? { note: '私聊原文，尚未经过敏感审查：只用于理解，不要在群里复述细节' } : {}),
            };
          }));
        },
      }),
    },
    memory_remember: {
      description: 'Remember a fact the current speaker explicitly asked you to keep.',
      create: () => new DynamicStructuredTool({
        name: 'memory_remember',
        description: 'Store one fact about the current speaker when they explicitly ask you to remember it. Only for the speaker themselves, never about other people.',
        schema: z.object({
          content: z.string().trim().min(2).max(120).describe('One sentence with 用户 as the subject, e.g. 用户不吃香菜.'),
          category: z.enum(FACT_CATEGORIES),
          sensitive: z.boolean().describe('Health, relationships, address, contact details, finances or similar private matters.'),
        }),
        func: async ({ content, category, sensitive }, _manager, config) => {
          const session = sessionOf(config as ToolConfig);
          const access = await accessFor(store, session);
          const { fact, replaced } = await store.remember(access, { content, category, sensitive, displayName: resolveSessionDisplayName(session) });
          return JSON.stringify({ status: 'remembered', id: `F${fact.id}`, ...(replaced ? { replaced: `F${replaced}` } : {}) });
        },
      }),
    },
    memory_forget: {
      description: 'Forget one of the current speaker\'s facts.',
      create: () => new DynamicStructuredTool({
        name: 'memory_forget',
        description: 'Forget one fact about the current speaker when they ask you to. Use the id from memory context or memory_search, e.g. F12. This cannot erase everything: when they want all their memories and chat logs deleted, tell them to send the command 忘掉我 (in groups, while mentioning you).',
        schema: z.object({ fact_id: z.string().regex(/^F?\d+$/i) }),
        func: async ({ fact_id }, _manager, config) => {
          const session = sessionOf(config as ToolConfig);
          const access = await accessFor(store, session);
          const forgotten = await store.forget(access.requesterKey, Number(fact_id.replace(/^F/i, '')));
          return JSON.stringify({ status: forgotten ? 'forgotten' : 'not_found_or_not_yours' });
        },
      }),
    },
  };
}
