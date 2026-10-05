import type { Session } from 'koishi';
import type { PromptFragmentPolicyServiceLike } from '../../prompt-fragment-policy/index.js';
import { beginPromptAssemblyTurn, registerPromptFragment } from '../../../shared/prompt-context/index.js';
import type { RoleRoutineSlot } from '../../../shared/presets/schema.js';
import { resolveSessionDisplayName } from '../../../shared/session/index.js';
import { getNaturalTriggerState } from '../../../shared/natural-trigger-state.js';
import type { DialogueTurn } from '../../../types/dialogue.js';
import {
  buildNaturalTriggerReference,
  buildProactiveOpeningState,
  buildUserContextReference,
  resolvePersonaRoutineState,
  resolveUserTurnIntentState,
} from './turn-context.js';

export interface ContextPresetLookup {
  findContextPresetInput: (value: string) => {
    value?: { id: string; role: { definition: { routine?: RoleRoutineSlot[] } } };
  };
}

/**
 * Opens the prompt assembly turn under the context preset's fragment policy and registers
 * who is speaking, when, and how the turn was triggered.
 */
export async function registerTurnMetadata(
  turn: DialogueTurn & { options: { messageId?: string } },
  services: { promptFragmentPolicy: Pick<PromptFragmentPolicyServiceLike, 'get'>; presets?: ContextPresetLookup },
): Promise<void> {
  const { session, conversationId, room } = turn;
  const inputMessage = turn.options.inputMessage;
  if (!inputMessage) return;

  const roomPreset = room.preset?.trim();
  if (!roomPreset) {
    throw new Error(`conversation ${conversationId} has no context preset.`);
  }
  // A new conversation opened by an alias keyword (e.g. "小祥 ...") carries the alias, not the id.
  const contextPreset = services.presets?.findContextPresetInput(roomPreset).value;
  const fragmentPolicy = await services.promptFragmentPolicy.get(contextPreset?.id ?? roomPreset);
  beginPromptAssemblyTurn(conversationId, {
    turnId: turn.options.messageId,
    selection: fragmentPolicy.config,
  });

  const now = Date.now();
  registerPromptFragment(conversationId, {
    source: 'qqbot_turn_context',
    title: 'User Turn Metadata',
    authority: 'reference',
    trust: 'trusted',
    ttl: 'turn',
    channel: 'required',
    payload: {
      kind: 'json',
      value: buildUserContextReference(resolveSessionDisplayName(session), now, {
        personaState: resolvePersonaRoutineState(contextPreset?.role.definition.routine, now),
        chatType: session.isDirect ? 'private' : 'group',
      }),
    },
  });

  const turnIntent = resolveUserTurnIntentState((session as Session).stripped?.content, inputMessage.content);
  if (turnIntent.mode === 'proactive_opening') {
    registerPromptFragment(conversationId, {
      source: 'qqbot_proactive_opening_mode',
      title: 'Proactive Opening State',
      authority: 'assistant_state',
      trust: 'trusted',
      ttl: 'turn',
      channel: 'required',
      payload: {
        kind: 'json',
        value: buildProactiveOpeningState(turnIntent),
      },
    });
  }

  const naturalTrigger = getNaturalTriggerState(session as unknown as Record<string, unknown>);
  if (naturalTrigger && !naturalTrigger.explicit) {
    registerPromptFragment(conversationId, {
      source: 'qqbot_natural_trigger',
      title: 'Natural Trigger Context',
      authority: 'reference',
      trust: 'trusted',
      ttl: 'turn',
      channel: 'required',
      payload: {
        kind: 'json',
        value: buildNaturalTriggerReference(naturalTrigger),
      },
    });
  }
}
