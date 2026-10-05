import { expect, it, vi } from 'vitest';
import type { MemoryMessage } from '../../../src/types/memory.js';
import { validateExtraction, type ExtractionInput, type RawExtraction } from '../../../src/plugins/memory/extraction.js';

vi.mock('koishi', async () => (await import('node:module')).createRequire(import.meta.url)('koishi'));

function message(id: number, sender: string, text: string): MemoryMessage {
  return {
    id, conversationKey: 'onebot:300:private:200', isDirect: true, platformMessageId: String(id), senderKey: `onebot:${sender}`,
    senderName: sender, fromBot: sender === '300', replyToUserKeys: [], at: id, text, media: [], sensitivity: 'private', segmentId: 1,
  };
}

const input: ExtractionInput = {
  platform: 'onebot',
  context: [message(1, '200', '前文的话')],
  messages: [message(2, '200', '记住我不吃香菜'), message(3, '300', '好的，记住了')],
  candidates: new Map([['onebot:200', [{ id: 7, category: 'preference', content: '用户喜欢香菜' }]]]),
};

const fact = (changes: Partial<RawExtraction['facts'][number]>): RawExtraction['facts'][number] => ({
  op: 'add', speakerId: '200', factId: null, content: '用户不吃香菜', category: 'preference', importance: 3,
  sensitive: false, origin: 'explicit_request', evidence: [2], ...changes,
});

it('accepts an explicit request grounded in the speaker\'s own message', () => {
  const result = validateExtraction({ episodes: [], facts: [fact({}), fact({ op: 'invalidate', factId: 7, content: '' })] }, input);
  expect(result.rejected).toEqual([]);
  expect(result.facts.map(({ op, userKey, factId }) => ({ op, userKey, factId }))).toEqual([
    { op: 'add', userKey: 'onebot:200', factId: null },
    { op: 'invalidate', userKey: 'onebot:200', factId: 7 },
  ]);
});

it.each([
  ['a context message as evidence', fact({ evidence: [1] }), 'evidence outside this segment'],
  ['only the bot reply as evidence', fact({ evidence: [3] }), 'evidence lacks the speaker\'s own message'],
  ['an add that names a fact', fact({ factId: 7 }), 'add must not reference a fact'],
  ['an update of an unknown fact', fact({ op: 'update', factId: 8 }), 'referenced fact is not a candidate of this speaker'],
  ['empty content', fact({ content: '  ' }), 'content empty or too long'],
  ['importance outside the scale', fact({ importance: 9 }), 'importance outside 1-5'],
  ['a speaker who only appears in context', fact({ speakerId: '999' }), 'speaker did not speak in this segment'],
])('rejects %s', (_case, raw, reason) => {
  expect(validateExtraction({ episodes: [], facts: [raw] }, input)).toEqual({ episodes: [], facts: [], rejected: [{ kind: 'fact', reason }] });
});
