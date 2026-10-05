import { describe, expect, it } from 'vitest';
import { DialogueContributors } from '../../../../src/plugins/reply/dialogue/contributors.js';
import {
  beginPromptAssemblyTurn,
  clearPromptAssemblyTurn,
  peekPromptFragments,
  type PromptFragment,
} from '../../../../src/plugins/shared/prompt-context/index.js';
import type { DialogueTurn } from '../../../../src/types/dialogue.js';

function fragment(source: string): PromptFragment {
  return {
    source, title: source, authority: 'reference', trust: 'trusted', ttl: 'turn', channel: 'required',
    payload: { kind: 'text', value: source },
  };
}

function turn(conversationId: string): DialogueTurn {
  return { session: {} as DialogueTurn['session'], conversationId, room: { conversationId }, options: {} };
}

const settleIn = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('dialogue contributors', () => {
  it('registers context fragments in contributor order, not completion order', async () => {
    const dialogue = new DialogueContributors();
    dialogue.register('attachment-context', async () => [fragment('attachment')]);
    dialogue.register('memory', async () => { await settleIn(20); return [fragment('memory')]; });
    dialogue.register('native-features', async () => { await settleIn(5); return [fragment('native')]; });
    dialogue.register('sticker', () => undefined);

    beginPromptAssemblyTurn('conv-order', { turnId: 'turn-1' });
    await dialogue.contextualize(turn('conv-order'));

    expect(peekPromptFragments('conv-order').map((item) => item.source)).toEqual(['native', 'memory', 'attachment']);
    clearPromptAssemblyTurn('conv-order');
  });

  it('runs ingest before the turn and leaves context contributors out of it', async () => {
    const dialogue = new DialogueContributors();
    const calls: string[] = [];
    dialogue.register('attachment-archive', () => { calls.push('archive'); });
    dialogue.register('memory', () => { calls.push('memory'); });

    await dialogue.ingest(turn('conv-ingest'));

    expect(calls).toEqual(['archive']);
  });

  it('rejects a second contributor under the same name until the first unregisters', () => {
    const dialogue = new DialogueContributors();
    const unregister = dialogue.register('memory', () => undefined);

    expect(() => dialogue.register('memory', () => undefined)).toThrow('already registered');
    unregister();
    expect(() => dialogue.register('memory', () => undefined)).not.toThrow();
  });
});
