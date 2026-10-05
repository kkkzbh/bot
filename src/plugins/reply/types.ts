import { Context, type Session, type Universal } from 'koishi';
import type { FeaturePolicyServiceLike } from '../../types/feature-policy.js';
import type { ToolPolicyServiceLike } from '../../types/tool-policy.js';
import { type StickerCapabilityState } from '../sticker/index.js';
import { type VoiceOutputLanguage } from '../../shared/voice/index.js';
import { type BotMessageContent, type OutboundMessageSegment } from '../../shared/outbound/index.js';
import { type QqbotChatLunaContextOptionsLike } from '../../shared/chatluna/conversation.js';
import { type MainChatReplyOutputContract } from '../../shared/llm/index.js';
import { type ModelConfigService, type ResolvedModelTarget } from '../../model-config/index.js';
import type { NaturalTriggerConfigService } from '../triggers/group-natural/index.js';
import { type ReplyRoute, type TurnContext } from './pipeline/types.js';
import { type ModalityPreferenceDatabase } from './modality/preference-store.js';
import { ExplicitModalityInvariantError } from './modality/explicit-invariant.js';
import { type ReplyDeliveryCheckpointDatabase } from './delivery/checkpoint-store.js';
import { type ContextPresetLookup } from './prompt/turn-metadata.js';
import type { PromptFragmentPolicyServiceLike } from '../prompt-fragment-policy/index.js';

export interface QqVoiceState {
  transcript: string;
  durationMs: number;
  source: string;
}

type ReplyCapabilitySource = 'cached' | 'probed';

type VoiceOutputFailureCode =
  | 'feature_disabled'
  | 'tts_not_configured'
  | 'platform_record_unsupported'
  | 'platform_capability_rpc'
  | 'tts_health_pending'
  | 'tts_health_http'
  | 'tts_health_timeout'
  | 'tts_health_transport'
  | 'tts_synthesis_http'
  | 'tts_synthesis_timeout'
  | 'tts_synthesis_transport'
  | 'tts_synthesis_invalid_audio'
  | 'voice_delivery_rpc'
  | 'voice_content_empty'
  | 'voice_content_word_limit'
  | 'voice_content_duration_limit';

export interface VoiceOutputFailure {
  code: VoiceOutputFailureCode;
  stage: 'policy' | 'configuration' | 'platform_capability' | 'health_probe' | 'synthesis' | 'content_validation' | 'delivery';
  operation: string;
  httpStatus?: number;
  providerCode?: string;
  limit?: number;
}

export interface ReplyCapabilitySnapshot {
  canMultiline: true;
  canVoice: boolean;
  voiceOutputLanguage: VoiceOutputLanguage;
  source: ReplyCapabilitySource;
  refreshedAt: number;
  voiceFailure?: VoiceOutputFailure | null;
}

export interface ReplyTransportState {
  nativeContext?: MiddlewareContextLike;
  capabilitySnapshot?: ReplyCapabilitySnapshot;
  runId?: string;
  suppressErrorNotice?: boolean;
  handleRequestModelError?: (
    error: unknown,
    requestState: { requestBoundaryPersisted: boolean },
  ) => Promise<string | void> | string | void;
  handleRequestBoundaryPersisted?: () => Promise<void> | void;
}

export interface ReplyV2State {
  route?: ReplyRoute;
}

export type ReplySessionLike = Session & {
  stripped?: { content?: string };
  state?: Record<string, unknown> & {
    qqVoice?: QqVoiceState;
    qqReplyTransport?: ReplyTransportState;
    qqReplyV2?: ReplyV2State;
    qqSticker?: StickerCapabilityState;
  };
};
export type SessionWithVoiceState = ReplySessionLike;

export type OneBotInternalLike = {
  _request?: (action: string, params?: Record<string, unknown>) => Promise<unknown>;
  canSendRecord?: () => Promise<boolean>;
  getRecord?: (file: string, format: 'wav', fullPath?: boolean) => Promise<{ file?: string }>;
  sendPrivateMsg?: (...args: unknown[]) => Promise<unknown>;
  sendGroupMsg?: (...args: unknown[]) => Promise<unknown>;
};

export type OneBotBotLike = {
  selfId?: string;
  platform?: string;
  internal?: OneBotInternalLike;
  sendMessage: (
    channelId: string,
    content: BotMessageContent,
    guildId?: string,
    options?: Universal.SendOptions,
  ) => Promise<unknown>;
};

export type ReplyInputMessageLike = {
  content?: unknown;
  additional_kwargs?: Record<string, unknown>;
};

export type ReplyOutputContractApplyOptions = {
  modelTarget: ResolvedModelTarget;
  replyMode?: 'agent' | 'automation';
  capabilitySnapshot?: Pick<NonNullable<TurnContext['capabilitySnapshot']>, 'canMention' | 'canVoice' | 'canSticker' | 'stickerIntentHints' | 'voiceOutputLanguage'> | null;
  replyOutputContract?: MainChatReplyOutputContract;
};

export type MiddlewareContextLike = {
  options?: QqbotChatLunaContextOptionsLike & {
    invocation?: { toolMask?: import('../../types/tool-policy.js').ToolMask; requestId: string; delivery: 'capture'; source: { kind: string }; variables: Record<string, unknown>; signal?: AbortSignal; persist: boolean };
    finalResponseMessage?: { content?: unknown; [key: string]: unknown } | null;
    messageId?: string;
    inputMessage?: ReplyInputMessageLike;
    responseMessage?: {
      content?: unknown;
      additional_kwargs?: Record<string, unknown>;
    } | null;
  };
};

export type ReplyInputContentMeta = {
  hasImageInput: boolean;
  imageCount: number;
  hasVoiceInput: boolean;
};

export type ReplySpeakerFormatMeta = {
  version: 'speaker_id_v1';
  speakerId: string;
  speakerName: string;
  isDirect: boolean;
  preformatted?: boolean;
};

export interface TtsCapabilityState {
  lastKnownHealthy: boolean | null;
  lastProbeAt: number;
  lastProbeTurn: number;
  turnCounter: number;
  pendingProbe: Promise<boolean> | null;
  failureBackoffUntil: number;
  lastFailure: VoiceOutputFailure | null;
}

export interface PreparedVoiceDelivery {
  segment: OutboundMessageSegment & { kind: 'voice-block' };
  text: string;
  style: 'white' | 'black';
  wav: Uint8Array;
}

export interface PreparedStickerDelivery {
  segment: OutboundMessageSegment & { kind: 'sticker-block' };
  historyLine: string;
  buffer: Buffer;
  mime: string;
}

export type ReplyPlanDeliveryResult =
  | { status: 'delivered'; historyText: string }
  | {
      status: 'failed_semantic';
      historyText: string;
      semanticFailure: ExplicitModalityInvariantError;
    }
  | { status: 'failed_before_send'; historyText: string }
  | { status: 'failed_after_partial_send'; historyText: string }
  | { status: 'outcome_unknown'; historyText: string }
  | { status: 'transport_unavailable'; historyText: string }
  | { status: 'interrupted'; historyText: string };

export type DeliveryReceipt = string[];

export type ChatLunaLike = {
  chat?: unknown;
  createChatModel?: (fullModelName: string) => Promise<{ value?: { invoke: (input: unknown, options?: Record<string, unknown>) => Promise<{ content?: unknown }> } | undefined }>;
  contextManager?: {
    inject: (options: {
      name: string;
      value: unknown;
      once?: boolean;
      conversationId?: string;
      stage?: string;
    }) => void;
  };
  chatChain?: {
    middleware: (name: string, middleware: (session: unknown, context: unknown) => Promise<number>, owner: Context) => {
      after: (name: string) => { before: (name: string) => unknown };
      before: (name: string) => unknown;
    };
    receiveMessage?: (session: unknown, ctx?: unknown) => Promise<unknown>;
  };
};

export type ChatLunaChainLike = NonNullable<ChatLunaLike['chatChain']>;
export type ChatLunaChainBuilderLike = ReturnType<ChatLunaChainLike['middleware']>;

export type ReplyVoiceServicesLike = {
  chatluna?: ChatLunaLike;
  featurePolicy?: FeaturePolicyServiceLike;
  modelConfig?: ModelConfigService;
  naturalTriggerConfig?: NaturalTriggerConfigService;
  toolPolicy?: ToolPolicyServiceLike;
  promptFragmentPolicy?: PromptFragmentPolicyServiceLike;
  qqbotPresets?: ContextPresetLookup;
  database: ModalityPreferenceDatabase & ReplyDeliveryCheckpointDatabase;
};

export type IncomingElementLike = {
  type?: string;
  attrs?: Record<string, unknown>;
};
