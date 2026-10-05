import '../../../support/koishi-runtime-fixture.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerTurnMetadata } from '../../../../src/plugins/reply/prompt/turn-metadata.js';
import {
  beginPromptAssemblyTurn,
  clearPromptAssemblyTurn,
  compilePromptEnvelope,
  peekPromptFragments,
  registerPromptFragment,
} from '../../../../src/plugins/shared/prompt-context/index.js';
import type { DialogueTurn } from '../../../../src/types/dialogue.js';

const selection = { attachmentReferences: false, nativeCapabilities: true };

function services() {
  return {
    promptFragmentPolicy: {
      get: vi.fn(async (contextPresetId: string) => ({
        contextPresetId, revision: 1, source: 'override' as const, updatedAt: null, config: selection,
      })),
    },
    presets: {
      findContextPresetInput: vi.fn((value: string) => ({
        value: ['sakiko', '小祥'].includes(value) ? { id: 'sakiko', role: { definition: {} } } : undefined,
      })),
    },
  };
}

function turn(conversationId: string, preset: string, text: string, messageId?: string): DialogueTurn & { options: { messageId?: string } } {
  return {
    session: { stripped: { content: text }, userId: 'u1', isDirect: false, author: { nick: '甲' } } as never,
    conversationId,
    room: { conversationId, preset },
    options: { messageId, inputMessage: { content: text } as never },
  };
}

afterEach(() => {
  for (const id of ['conv-run', 'conv-alias', 'conv-empty']) clearPromptAssemblyTurn(id);
});

describe('reply turn metadata', () => {
  it('keeps fragments the reply run registered under the same turn id', async () => {
    beginPromptAssemblyTurn('conv-run', { turnId: 'qqreply:run-1' });
    registerPromptFragment('conv-run', {
      source: 'qqbot_reply_turn_state', title: 'Reply Turn State', authority: 'assistant_state', trust: 'trusted',
      ttl: 'turn', channel: 'required', payload: { kind: 'text', value: 'state' },
    });

    await registerTurnMetadata(turn('conv-run', 'sakiko', '今天呢', 'qqreply:run-1'), services());

    expect(peekPromptFragments('conv-run').map((fragment) => fragment.source))
      .toEqual(['qqbot_reply_turn_state', 'qqbot_turn_context']);
  });

  it('applies the fragment policy of the canonical preset behind a keyword alias', async () => {
    const lookup = services();
    beginPromptAssemblyTurn('conv-alias', { turnId: 'msg-alias' });
    registerPromptFragment('conv-alias', {
      source: 'qqbot_recent_attachments', title: 'Recent Attachments', authority: 'reference', trust: 'trusted',
      ttl: 'turn', channel: 'attachmentReferences', payload: { kind: 'text', value: 'att_1' },
    });

    await registerTurnMetadata(turn('conv-alias', '小祥', '还没睡啊', 'msg-alias'), lookup);

    expect(lookup.promptFragmentPolicy.get).toHaveBeenCalledWith('sakiko');
    const compiled = compilePromptEnvelope('conv-alias')?.fragments.map((fragment) => fragment.source);
    expect(compiled).toContain('qqbot_turn_context');
    expect(compiled).not.toContain('qqbot_recent_attachments');
  });

  it('marks a mention-only message as a proactive opening', async () => {
    await registerTurnMetadata(turn('conv-empty', 'sakiko', ''), services());

    expect(peekPromptFragments('conv-empty').map((fragment) => fragment.source))
      .toEqual(['qqbot_turn_context', 'qqbot_proactive_opening_mode']);
  });
});
