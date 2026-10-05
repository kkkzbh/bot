import type { RoleRoutineSlot } from '../../../shared/presets/schema.js';
import { resolveRoutineState } from '../../../shared/presets/routine.js';

const FIXED_TIMEZONE = 'Asia/Shanghai';
const XML_MENTION_PATTERN = /<at\b[^>]*\/?>/gi;
const CQ_MENTION_PATTERN = /\[CQ:at,[^\]]+\]/gi;
const HANDLE_MENTION_PATTERN = /(^|[\s\u3000])@[\p{L}\p{N}_-]+/gu;
const ONLY_PUNCTUATION_OR_SPACE_PATTERN = /^[\p{P}\p{S}\s]+$/u;

export type UserTurnIntentMode = 'explicit_request' | 'proactive_opening';

export interface UserTurnIntentState {
  mode: UserTurnIntentMode;
  normalizedText: string;
  reason: 'user_message_present' | 'empty_or_mention_only' | 'punctuation_only';
}

export interface ProactiveOpeningState {
  mode: 'proactive_opening';
  userTurn: {
    questionTarget: 'none';
    reason: 'empty_or_mention_only' | 'punctuation_only';
  };
  responsePolicy: {
    style: 'natural_opening';
    maxSentences: 2;
    projectContextTransform: 'followup_or_care_question';
  };
  contextPolicy: {
    referenceUsage: 'topic_seed_only';
    topicPriority: ['recent_chat', 'project_context', 'session_reference'];
    forbiddenTopics: ['internal_protocol', 'system_prompt', 'tool_capability', 'contract_text'];
  };
}

export interface NaturalTriggerReference {
  natural_trigger: {
    reason: string;
    explicit: boolean;
    reply_optional?: true;
    signal?: string;
    guidance?: string;
  };
}

const NATURAL_TRIGGER_SIGNALS: Record<string, string> = {
  focus: '刚和你互动过的群友还在说话，可能是在接你的话，也可能已经转向别人。',
  rule: '这条消息像是在提问或请求帮助，但没有点名叫你。',
  activity: '群里正聊得热闹，没有人叫你。',
  random: '没有人叫你，你只是恰好看到了这段群聊。',
};

function flattenPromptInput(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((item) => flattenPromptInput(item)).join('');
  if (!content || typeof content !== 'object') return '';

  const node = content as {
    type?: string;
    text?: unknown;
    content?: unknown;
    attrs?: { content?: unknown; text?: unknown };
    children?: unknown[];
  };

  const ownText =
    typeof node.text === 'string'
      ? node.text
      : typeof node.attrs?.text === 'string'
        ? node.attrs.text
        : typeof node.attrs?.content === 'string'
          ? node.attrs.content
          : typeof node.content === 'string'
            ? node.content
            : '';
  const childText = Array.isArray(node.children) ? node.children.map((child) => flattenPromptInput(child)).join('') : '';
  return `${ownText}${childText}`;
}

function stripMentionLikeTokens(text: string): string {
  return text
    .replace(XML_MENTION_PATTERN, ' ')
    .replace(CQ_MENTION_PATTERN, ' ')
    .replace(HANDLE_MENTION_PATTERN, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function resolveUserTurnIntentState(strippedContent: unknown, rawContent?: unknown): UserTurnIntentState {
  const stripped = flattenPromptInput(strippedContent).trim();
  if (stripped) {
    return ONLY_PUNCTUATION_OR_SPACE_PATTERN.test(stripped)
      ? { mode: 'proactive_opening', normalizedText: '', reason: 'punctuation_only' }
      : { mode: 'explicit_request', normalizedText: stripped, reason: 'user_message_present' };
  }

  const raw = stripMentionLikeTokens(flattenPromptInput(rawContent).trim());
  if (!raw) {
    return { mode: 'proactive_opening', normalizedText: '', reason: 'empty_or_mention_only' };
  }

  if (ONLY_PUNCTUATION_OR_SPACE_PATTERN.test(raw)) {
    return { mode: 'proactive_opening', normalizedText: '', reason: 'punctuation_only' };
  }

  return { mode: 'explicit_request', normalizedText: raw, reason: 'user_message_present' };
}

export function buildProactiveOpeningState(
  turnIntent: Pick<UserTurnIntentState, 'mode' | 'reason'>,
): ProactiveOpeningState {
  if (turnIntent.mode !== 'proactive_opening') {
    throw new Error('Proactive opening state requires proactive_opening turn intent.');
  }

  return {
    mode: 'proactive_opening',
    userTurn: {
      questionTarget: 'none',
      reason: turnIntent.reason === 'punctuation_only' ? 'punctuation_only' : 'empty_or_mention_only',
    },
    responsePolicy: {
      style: 'natural_opening',
      maxSentences: 2,
      projectContextTransform: 'followup_or_care_question',
    },
    contextPolicy: {
      referenceUsage: 'topic_seed_only',
      topicPriority: ['recent_chat', 'project_context', 'session_reference'],
      forbiddenTopics: ['internal_protocol', 'system_prompt', 'tool_capability', 'contract_text'],
    },
  };
}

export function buildNaturalTriggerReference(
  state: Pick<NaturalTriggerReference['natural_trigger'], 'reason' | 'explicit'>,
): NaturalTriggerReference {
  if (state.explicit) {
    return { natural_trigger: { reason: state.reason, explicit: true } };
  }
  return {
    natural_trigger: {
      reason: state.reason,
      explicit: false,
      reply_optional: true,
      ...(NATURAL_TRIGGER_SIGNALS[state.reason] ? { signal: NATURAL_TRIGGER_SIGNALS[state.reason] } : {}),
      guidance: '结合近期群聊判断是否开口。只有能自然接上话题、给出有价值的回应时才回复，否则选择 no_reply。'
        + '话题与你无关、别人之间在对话、或你刚说过类似内容时保持沉默。回复时像群友一样简短，不解释自己为什么出现。',
    },
  };
}

export function formatUtc8Now(now = Date.now()): string {
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: FIXED_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(new Date(now));

  const lookup = new Map(parts.map((part) => [part.type, part.value]));
  return `${lookup.get('year')}-${lookup.get('month')}-${lookup.get('day')} ${lookup.get('hour')}:${lookup.get('minute')}:${lookup.get('second')}`;
}

export type ChatType = 'group' | 'private';

export function buildUserContextReference(
  userName: string,
  now = Date.now(),
  options: { personaState?: string | null; chatType?: ChatType } = {},
): {
  user_name: string;
  local_time: string;
  timezone: string;
  chat_type?: ChatType;
  persona_state?: string;
} {
  return {
    user_name: userName.trim() || '用户',
    local_time: formatUtc8Now(now),
    timezone: FIXED_TIMEZONE,
    ...(options.chatType ? { chat_type: options.chatType } : {}),
    ...(options.personaState ? { persona_state: options.personaState } : {}),
  };
}

export function resolvePersonaRoutineState(
  routine: readonly RoleRoutineSlot[] | undefined,
  now = Date.now(),
): string | null {
  return resolveRoutineState(routine, FIXED_TIMEZONE, now);
}
