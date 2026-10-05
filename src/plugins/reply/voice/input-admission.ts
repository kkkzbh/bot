import { h } from 'koishi';
import { extractTextContentWithoutVoice, isVoiceInputRuntimeAvailable } from '../../../shared/voice/index.js';
import { normalizeGroupId } from '../../../shared/group-id.js';
import type { NaturalTriggerConfigService } from '../../triggers/group-natural/index.js';
import { type RuntimeConfig } from '../config.js';
import { type IncomingElementLike, type QqVoiceState, type SessionWithVoiceState } from '../types.js';

export function getTextInputContent(session: SessionWithVoiceState): string {
  // Koishi's stripped content still carries the <audio> markup of a voice message.
  const stripped = session.stripped?.content
    ? h.parse(session.stripped.content).filter((element) => element.type !== 'audio').join('').trim()
    : '';
  if (stripped) return stripped;
  return extractTextContentWithoutVoice(session.content ?? '');
}

function getIncomingElements(session: SessionWithVoiceState): IncomingElementLike[] {
  if (Array.isArray(session.elements)) {
    return session.elements as IncomingElementLike[];
  }
  return h.parse(session.content ?? '') as IncomingElementLike[];
}

function resolveIncomingGroupId(session: SessionWithVoiceState): string | null {
  return normalizeGroupId(session.guildId) ?? normalizeGroupId(session.channelId);
}

function isIncomingGroupVoiceExplicitlyAddressed(session: SessionWithVoiceState): boolean {
  const botSelfId = session.bot?.selfId?.trim();
  if (!botSelfId) return false;

  const stripped = session.stripped as { atSelf?: unknown } | undefined;
  if (stripped?.atSelf === true) return true;

  const quote = session.quote as { user?: { id?: unknown } } | undefined;
  if (String(quote?.user?.id ?? '').trim() === botSelfId) return true;

  return getIncomingElements(session).some((element) => {
    const type = typeof element?.type === 'string' ? element.type.toLowerCase() : '';
    if (type !== 'at') return false;
    return String(element.attrs?.id ?? '').trim() === botSelfId;
  });
}

export async function shouldHandleIncomingVoiceInput(args: {
  runtime: RuntimeConfig;
  /** Absent while the natural trigger plugin is disabled. */
  naturalTriggerConfig: NaturalTriggerConfigService | undefined;
  session: SessionWithVoiceState;
}): Promise<boolean> {
  const { runtime, naturalTriggerConfig, session } = args;
  if (!isVoiceInputRuntimeAvailable(runtime)) return false;
  if (session.isDirect) return true;
  if (isIncomingGroupVoiceExplicitlyAddressed(session)) return true;

  const naturalTrigger = naturalTriggerConfig?.getRuntimeSnapshot();
  if (!naturalTrigger) return false;
  if (!naturalTrigger.config.enabled || !naturalTrigger.config.voiceAdmission.enabled) return false;
  const groupId = resolveIncomingGroupId(session);
  return Boolean(groupId && naturalTrigger.allowedGroupIds.has(groupId));
}

export function updateVoiceState(session: SessionWithVoiceState, state: QqVoiceState): void {
  const current = session.state ?? {};
  current.qqVoice = state;
  session.state = current;
}
