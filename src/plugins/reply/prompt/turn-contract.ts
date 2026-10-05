import { type StickerCapabilityState } from '../../sticker/index.js';
import {
  clearPromptAssemblyTurn,
  injectPromptEnvelope,
  peekPromptFragments,
  registerPromptFragment,
  type PromptEnvelopeMessage,
} from '../../../shared/prompt-context/index.js';
import { type ReplyCompilerOutputProtocol } from '../pipeline/compiler.js';
import {
  buildReplyOutputContractAdditionalKwargs,
  buildModelReplyOutputContract,
  type MainChatReplyOutputContract,
} from '../../../shared/llm/index.js';
import { type ResolvedModelTarget } from '../../../model-config/index.js';
import { type TurnContext, type TurnInput, type TurnInputImagePart } from '../pipeline/types.js';
import {
  buildReplyPromptCompilerInput,
  compileReplyPromptEnvelope,
} from './compiler.js';
import { type ReplyTurnContinuationContext, type ReplyRuntimeRoomLike } from '../runtime/index.js';
import { type ModalityPolicySnapshot } from '../modality/director.js';
import {
  type ChatLunaLike,
  type MiddlewareContextLike,
  type ReplyCapabilitySnapshot,
  type ReplyInputContentMeta,
  type ReplyInputMessageLike,
  type ReplyOutputContractApplyOptions,
  type ReplySpeakerFormatMeta,
  type SessionWithVoiceState,
} from '../types.js';

export function canSessionUseMention(session: SessionWithVoiceState): boolean {
  return !session.isDirect;
}

function resolveStickerIntentHints(state: StickerCapabilityState | undefined): string[] {
  if (!state?.catalog) return [];
  const presetScope = state.preset ? `persona:${state.preset.trim().toLowerCase()}` : null;
  const hints = state.catalog.entries
    .filter((entry) => entry.scopes.some((scope) => (
      scope.trim().toLowerCase() === 'global'
      || (presetScope != null && scope.trim().toLowerCase() === presetScope)
    )))
    .flatMap((entry) => entry.moods)
    .map((value) => value.trim())
    .filter(Boolean);
  return [...new Set(hints)].slice(0, 12);
}

export function buildTurnCapabilitySnapshot(
  session: SessionWithVoiceState,
  snapshot: ReplyCapabilitySnapshot,
  modalityPolicy: ModalityPolicySnapshot,
  stickerState: StickerCapabilityState | null,
  imageAssetRefs: readonly string[],
): NonNullable<TurnContext['capabilitySnapshot']> {
  const stickerAvailableCount = stickerState?.availableCount ?? 0;
  const voiceIntentAllowed = modalityPolicy.canVoice || modalityPolicy.voiceReason === 'explicit_request';
  const stickerIntentAllowed = modalityPolicy.canSticker || modalityPolicy.stickerReason === 'explicit_request';
  return {
    canMultiline: snapshot.canMultiline,
    canMention: canSessionUseMention(session),
    canVoice: voiceIntentAllowed,
    voiceOutputLanguage: snapshot.voiceOutputLanguage,
    canSticker: stickerIntentAllowed,
    stickerAvailableCount,
    stickerIntentHints: resolveStickerIntentHints(stickerState ?? undefined),
    imageAssetRefs: [...imageAssetRefs],
    source: snapshot.source,
  };
}

export function ensureReplyPluginRoom(room: ReplyRuntimeRoomLike | undefined): void {
  const chatMode = String((room as { chatMode?: unknown } | undefined)?.chatMode ?? '').trim();
  if (chatMode === 'plugin') return;

  throw new Error(`qqbot reply requires room.chatMode=plugin, got ${chatMode || 'unknown'}.`);
}

export function ensureSupportedStructuredReplyModel(
  target: ResolvedModelTarget,
): void {
  if (
    target.model.capabilities.structuredOutput
    && target.model.structuredOutputProtocol !== null
    && target.model.structuredOutputProtocol !== 'json_mode'
  ) {
    return;
  }
  throw new Error(
    `qqbot reply output contract requires a typed structured-output model, got ${target.canonicalModel}.`,
  );
}

export function applyReplyOutputContract(
  inputMessage: ReplyInputMessageLike,
  options: ReplyOutputContractApplyOptions,
): MainChatReplyOutputContract;
export function applyReplyOutputContract(
  inputMessage: ReplyInputMessageLike | undefined,
  options: ReplyOutputContractApplyOptions,
): MainChatReplyOutputContract | null;
export function applyReplyOutputContract(
  inputMessage: ReplyInputMessageLike | undefined,
  options: ReplyOutputContractApplyOptions,
): MainChatReplyOutputContract | null {
  if (!inputMessage) return null;

  ensureSupportedStructuredReplyModel(options.modelTarget);
  const replyOutputContract = options.replyOutputContract ?? buildModelReplyOutputContract({
    execution: options.replyMode === 'automation' ? 'structured' : 'dialogue',
    canonicalModel: options.modelTarget.canonicalModel,
    model: options.modelTarget.model,
    canVoice: options.capabilitySnapshot?.canVoice !== false,
    canMeme: options.capabilitySnapshot?.canSticker === true,
    stickerIntentHints: options.capabilitySnapshot?.stickerIntentHints,
    voiceOutputLanguage: options.capabilitySnapshot?.voiceOutputLanguage,
  });
  const overrideRequestParams = mergeReplyOverrideRequestParams(inputMessage.additional_kwargs, replyOutputContract.overrideRequestParams);
  const replyMode = options.replyMode ?? 'agent';

  inputMessage.additional_kwargs = {
    ...(inputMessage.additional_kwargs ?? {}),
    qqbot_reply_mode: replyMode,
    ...buildReplyOutputContractAdditionalKwargs(replyOutputContract, {
      overrideRequestParams,
    }),
  };
  return replyOutputContract;
}

export function mergeReplyOverrideRequestParams(
  additionalKwargs: Record<string, unknown> | undefined,
  overridePatch: Record<string, unknown> | null,
): Record<string, unknown> | null {
  const existingOverride = asPlainRecord(additionalKwargs?.overrideRequestParams);

  if (!existingOverride && !overridePatch) return null;
  return {
    ...(existingOverride ?? {}),
    ...(overridePatch ?? {}),
  };
}

function asPlainRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export function resolveReplyOutputProtocolFromMessage(
  inputMessage: ReplyInputMessageLike | undefined,
): ReplyCompilerOutputProtocol {
  if (!inputMessage) {
    throw new Error('reply executor requires inputMessage with qqbot_final_response_contract.protocol.');
  }

  const contract = asPlainRecord(inputMessage?.additional_kwargs?.qqbot_final_response_contract);
  const protocol = contract?.protocol;
  if (
    protocol === 'native_chat_json_schema' ||
    protocol === 'native_responses_json_schema' ||
    protocol === 'chat_reply_v1'
  ) {
    return protocol;
  }
  throw new Error('reply executor requires inputMessage with qqbot_final_response_contract.protocol.');
}

export function applyReplyTurnInputMetadata(
  inputMessage: ReplyInputMessageLike | undefined,
  turnInput: Pick<TurnInput, 'hasImageInput' | 'imageCount' | 'hasVoiceInput' | 'displayName' | 'userId' | 'isDirect'>,
): void {
  if (!inputMessage) return;

  const existingSpeakerFormat =
    (inputMessage.additional_kwargs?.qqbot_speaker_format as ReplySpeakerFormatMeta | undefined) ?? undefined;

  inputMessage.additional_kwargs = {
    ...(inputMessage.additional_kwargs ?? {}),
    qqbot_input_content_meta: {
      hasImageInput: turnInput.hasImageInput,
      imageCount: turnInput.imageCount,
      hasVoiceInput: turnInput.hasVoiceInput,
    } satisfies ReplyInputContentMeta,
    qqbot_speaker_format: {
      version: 'speaker_id_v1',
      speakerId: turnInput.userId,
      speakerName: turnInput.displayName,
      isDirect: turnInput.isDirect,
      ...(existingSpeakerFormat?.preformatted === true ? { preformatted: true } : {}),
    } satisfies ReplySpeakerFormatMeta,
  };
}

function cloneTurnInputImagePart(part: TurnInputImagePart): TurnInputImagePart {
  return {
    type: 'image_url',
    image_url: typeof part.image_url === 'string'
      ? part.image_url
      : { ...part.image_url },
  };
}

export function applyPreparedTurnInput(
  session: SessionWithVoiceState,
  context: MiddlewareContextLike,
  turnInput: TurnInput,
  inputTextSpeakerTagged?: boolean,
): void {
  const normalized = turnInput.text.trim();

  session.content = normalized;
  const inputMessage = context.options?.inputMessage;
  if (inputMessage) {
    inputMessage.content = turnInput.imageParts.length > 0
      ? [
          ...(normalized ? [{ type: 'text', text: normalized }] : []),
          ...turnInput.imageParts.map(cloneTurnInputImagePart),
        ]
      : normalized;

    const speakerFormat = inputMessage.additional_kwargs?.qqbot_speaker_format as ReplySpeakerFormatMeta | undefined;
    if (speakerFormat?.version === 'speaker_id_v1') {
      inputMessage.additional_kwargs = {
        ...(inputMessage.additional_kwargs ?? {}),
        qqbot_speaker_format: {
          ...speakerFormat,
          ...(inputTextSpeakerTagged ? { preformatted: true } : {}),
        },
      };
      if (!inputTextSpeakerTagged) {
        delete (inputMessage.additional_kwargs.qqbot_speaker_format as ReplySpeakerFormatMeta).preformatted;
      }
    }
  }
}

function buildReplyTurnStateText(context: ReplyTurnContinuationContext): string {
  const lines = ['这是一次回复中断后的重生成。'];
  if (context.alreadySentText) {
    lines.push('以下内容已经发给用户，不要重复：');
    lines.push(context.alreadySentText);
  }
  if (context.pendingUnitTexts.length > 0) {
    lines.push('以下内容是上一轮尚未发出的剩余发送单元，仅供承接参考，不要机械复述：');
    lines.push(context.pendingUnitTexts.join('\n'));
  }
  if (context.progressVisibleLines.length > 0) {
    lines.push('以下过程短句已经发给用户，不要重复开场，也不要当作最终答复：');
    lines.push(context.progressVisibleLines.join('\n'));
  }
  if (context.supplementalMessages.length > 0) {
    lines.push('在当前主消息之前，还收到了这些补充消息：');
    lines.push(...context.supplementalMessages);
  }
  lines.push('请基于当前用户输入，自然决定现在应该怎么回复。');
  return lines.join('\n');
}

export function registerReplyTurnStateFragment(
  conversationId: string,
  continuationContext: ReplyTurnContinuationContext | undefined,
): void {
  if (!continuationContext) return;
  registerPromptFragment(conversationId, {
    source: 'qqbot_reply_interrupt_state',
    title: 'Reply Interrupt State',
    authority: 'assistant_state',
    trust: 'trusted',
    ttl: 'turn',
    channel: 'required',
    payload: {
      kind: 'text',
      value: buildReplyTurnStateText(continuationContext),
    },
  });
}

export function injectReplyPromptEnvelope(args: {
  chatluna: ChatLunaLike;
  conversationId: string;
  turnContext: Pick<TurnContext, 'input' | 'policySnapshot' | 'capabilitySnapshot' | 'continuationContext'>;
  outputProtocol?: ReplyCompilerOutputProtocol;
}): PromptEnvelopeMessage[] {
  const contextManager = args.chatluna.contextManager;
  if (!contextManager) {
    throw new Error('reply prompt compiler requires chatluna.contextManager.');
  }

  const workingContext = peekPromptFragments(args.conversationId);
  const envelope = compileReplyPromptEnvelope(buildReplyPromptCompilerInput(args.turnContext, workingContext, {
    outputProtocol: args.outputProtocol,
  }));
  clearPromptAssemblyTurn(args.conversationId);
  if (!envelope?.messages.length) return [];

  injectPromptEnvelope(contextManager, {
    name: 'qqbot_reply_prompt_envelope',
    envelope,
    once: true,
    conversationId: args.conversationId,
  });

  return envelope.messages;
}
