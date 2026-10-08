import { Context, h, Logger } from 'koishi';
import {
  isOneBotContentBlockedError,
  isOneBotRpcTransportUnavailableError,
  isAuthoritativeOneBotActionRejection,
  extractOneBotFailureDetails,
} from './onebot-errors.js';
import {
  createStickerHistoryLine,
  resolveStickerSelection,
  type StickerCapabilityState,
} from '../../sticker/index.js';
import { normalizeVoiceSynthesisText, pickVoiceStyle } from '../voice/tts.js';
import {
  buildOutboundMessagePlanFromReplyPlan,
  createBotMessageDispatchers,
  createMessageMessageContent,
  createSessionMessageDispatchers,
  createQuotedMessageContent,
  createKeyedStrandRunner,
  dispatchOutboundMessagePlan,
  resolveReplyQueueKey,
  sanitizeStructuredReplyText,
  type OutboundMessageSegment,
  type ReplyTransportPlan,
} from '../../../shared/outbound/index.js';
import { ReplyRuntime } from '../runtime/index.js';
import { type ModalityPolicySnapshot } from '../modality/director.js';
import {
  assertExplicitModalityInvariant,
  ExplicitModalityInvariantError,
  type ExplicitReplyModality,
} from '../modality/explicit-invariant.js';
import { reconcileNativeHistory } from '../native-history.js';
import {
  ReplyDeliveryCheckpointStore,
  type ReplyDeliveryCheckpointRecord,
  type ReplyDeliveryPlannedUnit,
} from './checkpoint-store.js';
import { isReplyChatPlatform } from '../../../shared/session/index.js';
import { type RuntimeConfig } from '../config.js';
import {
  buildPlannedDeliveryUnits,
  buildPlannedUnitHistoryLines,
  downgradeVoiceSegmentsToText,
  formatVoiceOutputFailure,
  hasStickerSegments,
  hasVoiceSegments,
  removeStickerSegments,
  renderDeliveredReplyPlanHistoryText,
  replaceRequestedVoiceWithFailure,
  replaceStickerSegmentsWithFailure,
} from './plan-shaping.js';
import {
  type DeliveryReceipt,
  type OneBotBotLike,
  type PreparedStickerDelivery,
  type PreparedVoiceDelivery,
  type ReplyCapabilitySnapshot,
  type ReplyPlanDeliveryResult,
  type SessionWithVoiceState,
  type TtsCapabilityState,
  type VoiceOutputFailure,
} from '../types.js';
import {
  VoiceOutputError,
  countVoiceWords,
  createAudioDataUri,
  ensureCanSendRecord,
  estimateWavDurationMs,
  getTtsCapabilityState,
  isVoiceOutputConfigured,
  sharedReplyTransportCanSendRecordCache,
  sharedReplyTransportTtsCapabilityStates,
  synthesizeVoice,
  updateTtsCapabilityObservation,
} from '../voice/output.js';

const logger = new Logger('qq-voice');

export const sharedReplyTransportSendStrand = createKeyedStrandRunner();
class ReplyDeliveryReceiptError extends Error {
  constructor(readonly code: 'missing' | 'empty' | 'malformed') {
    super(`reply plan delivery returned an invalid receipt: ${code}`);
    this.name = 'ReplyDeliveryReceiptError';
  }
}

export function requireDeliveryReceipt(receipt: unknown): DeliveryReceipt {
  if (receipt == null) {
    throw new ReplyDeliveryReceiptError('missing');
  }
  if (!Array.isArray(receipt)) {
    throw new ReplyDeliveryReceiptError('malformed');
  }
  if (receipt.length === 0) {
    throw new ReplyDeliveryReceiptError('empty');
  }

  const messageIds = receipt.map((messageId) => {
    if (typeof messageId !== 'string' || !messageId.trim()) {
      throw new ReplyDeliveryReceiptError('malformed');
    }
    return messageId.trim();
  });
  return messageIds;
}

function buildContentBlockedFallbackText(session: SessionWithVoiceState): string {
  const fallback = session.isDirect
    ? '这个话题我不方便展开，换个别的吧。'
    : '这个话题我不方便在群里展开，换个别的吧。';
  return sanitizeStructuredReplyText(fallback, 'message');
}

export async function sendFailureReply(session: SessionWithVoiceState, message: string): Promise<DeliveryReceipt> {
  if (!session.channelId) {
    const { sendWhole } = createSessionMessageDispatchers(session);
    return requireDeliveryReceipt(await sendWhole(message));
  }

  const { sendWhole } = createBotMessageDispatchers(
    session.bot as OneBotBotLike,
    session.channelId,
    session,
  );
  return requireDeliveryReceipt(await sendWhole(message));
}

async function sendCheckpointedVisibleReply(args: {
  session: SessionWithVoiceState;
  replyRuntime: ReplyRuntime;
  runId: string;
  deliveryCheckpointStore: ReplyDeliveryCheckpointStore;
  deliveryCheckpoint: ReplyDeliveryCheckpointRecord;
  message: string;
}): Promise<void> {
  const [unit] = await args.deliveryCheckpointStore.appendPlannedUnits(
    args.deliveryCheckpoint,
    [{
      index: 0,
      kind: 'text-line',
      payload: { content: args.message },
      historyText: args.message,
      persistToHistory: true,
    }],
  );
  await args.deliveryCheckpointStore.beginUnit(args.deliveryCheckpoint, unit.index);
  try {
    const receipt = await sendFailureReply(args.session, args.message);
    await args.deliveryCheckpointStore.confirmUnit(args.deliveryCheckpoint, unit, receipt);
  } catch (error) {
    await args.deliveryCheckpointStore.markOutcomeUnknown(args.deliveryCheckpoint, error);
    throw error;
  }
  args.replyRuntime.recordCommittedUnit(args.runId, args.message);
}

export async function closeVisibleProgress(args: {
  session: SessionWithVoiceState;
  replyRuntime: ReplyRuntime;
  runId: string;
  deliveryCheckpointStore: ReplyDeliveryCheckpointStore;
  deliveryCheckpoint: ReplyDeliveryCheckpointRecord;
  message: string;
  normalizeHistory: (visibleText: string) => Promise<void>;
}): Promise<boolean> {
  const progress = args.replyRuntime.getProgressState(args.runId);
  if (!progress?.visibleLines.length) return false;

  const message = sanitizeStructuredReplyText(args.message, 'message');
  await sendCheckpointedVisibleReply({ ...args, message });
  await args.normalizeHistory(message);
  return true;
}

function formatExplicitModalityInvariantNotice(args: {
  failure: ExplicitModalityInvariantError;
  capability: ReplyCapabilitySnapshot;
  stickerState: StickerCapabilityState | null;
}): string {
  const { missingModalities } = args.failure;
  if (missingModalities.length === 1 && missingModalities[0] === 'voice' && !args.capability.canVoice) {
    return formatVoiceOutputFailure(args.capability.voiceFailure ?? {
      code: 'tts_health_pending',
      stage: 'health_probe',
      operation: 'tts.healthz',
    });
  }
  if (missingModalities.length === 1 && missingModalities[0] === 'sticker' && !args.stickerState?.catalog) {
    return '这次没找到合适的表情，我先不乱发。';
  }
  if (missingModalities.length === 2) {
    return '我刚才漏了你要的语音和表情包。你再叫我一次，我重新发。';
  }
  return missingModalities[0] === 'voice'
    ? '我刚才漏了语音。你再叫我一次，我重新发。'
    : '我刚才漏了你要的表情包。你再叫我一次，我重新发。';
}

export async function closeExplicitModalityInvariantFailure(args: {
  session: SessionWithVoiceState;
  replyRuntime: ReplyRuntime;
  runId: string;
  deliveryCheckpointStore: ReplyDeliveryCheckpointStore;
  deliveryCheckpoint: ReplyDeliveryCheckpointRecord;
  failure: ExplicitModalityInvariantError;
  capability: ReplyCapabilitySnapshot;
  stickerState: StickerCapabilityState | null;
  normalizeHistory: (visibleText: string) => Promise<void>;
}): Promise<void> {
  const message = sanitizeStructuredReplyText(
    formatExplicitModalityInvariantNotice(args),
    'message',
  );
  const closedProgress = await closeVisibleProgress({
    session: args.session,
    replyRuntime: args.replyRuntime,
    runId: args.runId,
    deliveryCheckpointStore: args.deliveryCheckpointStore,
    deliveryCheckpoint: args.deliveryCheckpoint,
    message,
    normalizeHistory: args.normalizeHistory,
  });
  if (closedProgress) return;

  await sendCheckpointedVisibleReply({ ...args, message });
  await args.normalizeHistory(message);
}

export async function reconcileReplyHistory(
  ctx: Context,
  room: Record<string, unknown> | undefined,
  requestId: string,
  visibleHistoryText: string,
  allowMissingBoundary = false,
): Promise<void> {
  const conversationId = typeof room?.conversationId === 'string' ? room.conversationId.trim() : '';
  if (!conversationId) {
    throw new Error('reply runtime history normalization requires room.conversationId.');
  }
  const result = await reconcileNativeHistory(
    ctx,
    { ...room!, requestId },
    visibleHistoryText.trim(),
  );
  const { requestBoundaryFound } = result;
  if (requestBoundaryFound === true) return;
  if (allowMissingBoundary && requestBoundaryFound === false) return;
  throw new Error(
    `reply runtime history normalization did not find request boundary for ${requestId}.`,
  );
}

async function prepareVoiceDeliveries(args: {
  runtime: RuntimeConfig;
  plan: ReplyTransportPlan;
  bot: OneBotBotLike;
  canSendRecordCache: Map<string, boolean>;
  ttsCapabilityStates: Map<string, TtsCapabilityState>;
  explicitVoiceRequested: boolean;
}): Promise<{ preparedByRaw: Map<string, PreparedVoiceDelivery>; effectivePlan: ReplyTransportPlan }> {
  const { runtime, plan, bot, canSendRecordCache, ttsCapabilityStates, explicitVoiceRequested } = args;
  const unavailablePlan = (failure: VoiceOutputFailure) => explicitVoiceRequested
    ? replaceRequestedVoiceWithFailure(plan, failure)
    : downgradeVoiceSegmentsToText(plan);
  const outboundPlan = buildOutboundMessagePlanFromReplyPlan(plan);
  if (!hasVoiceSegments(outboundPlan)) {
    return { preparedByRaw: new Map(), effectivePlan: plan };
  }
  if (!isVoiceOutputConfigured(runtime)) {
    return {
      preparedByRaw: new Map(),
      effectivePlan: unavailablePlan({
        code: 'tts_not_configured',
        stage: 'configuration',
        operation: 'tts.synthesize',
      }),
    };
  }
  let canSendRecord = false;
  try {
    canSendRecord = await ensureCanSendRecord(bot, canSendRecordCache);
  } catch (error) {
    if (!(error instanceof VoiceOutputError)) throw error;
    return {
      preparedByRaw: new Map(),
      effectivePlan: unavailablePlan(error.failure),
    };
  }
  if (!canSendRecord) {
    return {
      preparedByRaw: new Map(),
      effectivePlan: unavailablePlan({
        code: 'platform_record_unsupported',
        stage: 'platform_capability',
        operation: 'onebot.can_send_record',
      }),
    };
  }

  const voiceSegments = outboundPlan.segments.filter(
    (segment): segment is OutboundMessageSegment & { kind: 'voice-block' } => segment.kind === 'voice-block',
  );
  const ttsState = getTtsCapabilityState(runtime, ttsCapabilityStates);
  const preparedByRaw = new Map<string, PreparedVoiceDelivery>();

  try {
    const preparedEntries = await Promise.all(
      voiceSegments.map(async (segment) => {
        const text = normalizeVoiceSynthesisText(segment.content, runtime.voiceOutputLanguage);
        if (!text) {
          throw new VoiceOutputError({
            code: 'voice_content_empty',
            stage: 'content_validation',
            operation: 'voice.normalize',
          }, 'voice segment is empty after normalization.');
        }
        const wordCount = countVoiceWords(text);
        if (wordCount > runtime.outputMaxWords) {
          throw new VoiceOutputError({
            code: 'voice_content_word_limit',
            stage: 'content_validation',
            operation: 'voice.word_limit',
            limit: runtime.outputMaxWords,
          }, `voice segment exceeds ${runtime.outputMaxWords} words.`);
        }

        const style = runtime.voiceStyle === 'auto' ? pickVoiceStyle(text) : runtime.voiceStyle;
        const wav = await synthesizeVoice(runtime, { text, style, language: runtime.voiceOutputLanguage });
        const durationMs = estimateWavDurationMs(wav);
        if (durationMs == null) {
          throw new VoiceOutputError({
            code: 'tts_synthesis_invalid_audio',
            stage: 'synthesis',
            operation: 'tts.synthesize_response',
          }, 'TTS synthesis returned invalid WAV data.');
        }
        if (durationMs > runtime.outputMaxSeconds * 1000) {
          throw new VoiceOutputError({
            code: 'voice_content_duration_limit',
            stage: 'content_validation',
            operation: 'voice.duration_limit',
            limit: runtime.outputMaxSeconds,
          }, `voice segment exceeds ${runtime.outputMaxSeconds} seconds.`);
        }
        return [segment.raw, { segment, text, style, wav }] as const;
      }),
    );

    for (const [raw, prepared] of preparedEntries) {
      preparedByRaw.set(raw, prepared);
    }

    updateTtsCapabilityObservation(ttsState, true);
    return { preparedByRaw, effectivePlan: plan };
  } catch (error) {
    const failure = error instanceof VoiceOutputError
      ? error.failure
      : {
          code: 'tts_synthesis_transport' as const,
          stage: 'synthesis' as const,
          operation: 'tts.synthesize',
        };
    if (failure.stage !== 'content_validation') {
      updateTtsCapabilityObservation(ttsState, false, failure);
    }
    logger.warn(
      'voice preflight failed: stage=%s operation=%s code=%s httpStatus=%s providerCode=%s error=%s',
      failure.stage,
      failure.operation,
      failure.code,
      failure.httpStatus == null ? '<none>' : String(failure.httpStatus),
      failure.providerCode ?? '<none>',
      (error as Error).message,
    );
    return { preparedByRaw: new Map(), effectivePlan: unavailablePlan(failure) };
  }
}

async function prepareStickerDeliveries(args: {
  stickerState: StickerCapabilityState | null;
  plan: ReplyTransportPlan;
  explicitStickerRequested: boolean;
}): Promise<{ preparedByRaw: Map<string, PreparedStickerDelivery>; effectivePlan: ReplyTransportPlan }> {
  const { stickerState, plan, explicitStickerRequested } = args;
  const outboundPlan = buildOutboundMessagePlanFromReplyPlan(plan);
  if (!hasStickerSegments(outboundPlan)) {
    return { preparedByRaw: new Map(), effectivePlan: plan };
  }

  if (!stickerState?.catalog) {
    return {
      preparedByRaw: new Map(),
      effectivePlan: explicitStickerRequested
        ? replaceStickerSegmentsWithFailure(plan)
        : removeStickerSegments(plan),
    };
  }

  const stickerSegments = outboundPlan.segments.filter(
    (segment): segment is OutboundMessageSegment & { kind: 'sticker-block' } => segment.kind === 'sticker-block',
  );
  const preparedByRaw = new Map<string, PreparedStickerDelivery>();
  const effectiveSegments: ReplyTransportPlan['segments'] = [];
  const usedStickerIds = new Set<string>();
  let stickerIndex = 0;

  for (const segment of plan.segments) {
    if (segment.kind !== 'sticker') {
      effectiveSegments.push(segment);
      continue;
    }

    const outboundSticker = stickerSegments[stickerIndex];
    stickerIndex += 1;
    if (!outboundSticker) continue;

    const selected = resolveStickerSelection(stickerState.catalog, segment.content, stickerState.preset, {
      usedIds: usedStickerIds,
      sequenceIndex: preparedByRaw.size,
    });
    if (!selected) {
      if (explicitStickerRequested) {
        effectiveSegments.push({
          kind: 'message',
          parts: [{ kind: 'text', content: '这次没找到合适的表情，我先不乱发。' }],
        });
      }
      continue;
    }

    preparedByRaw.set(outboundSticker.raw, {
      segment: outboundSticker,
      historyLine: createStickerHistoryLine(selected),
      buffer: selected.buffer,
      mime: selected.mime,
    });
    usedStickerIds.add(selected.id.trim().toLowerCase());
    effectiveSegments.push(segment);
  }

  return { preparedByRaw, effectivePlan: { segments: effectiveSegments } };
}

async function deliverReplyPlanCore(args: {
  runtime: RuntimeConfig;
  session: SessionWithVoiceState;
  stickerState: StickerCapabilityState | null;
  plan: ReplyTransportPlan;
  sendStrand?: ReturnType<typeof createKeyedStrandRunner>;
  canSendRecordCache?: Map<string, boolean>;
  ttsCapabilityStates?: Map<string, TtsCapabilityState>;
  queueKey?: string | null;
  beginSend?: () => AbortSignal | null;
  wasInterrupted?: () => boolean;
  resolveQuoteTargetMessageId?: (supports: boolean) => string | null;
  onPlannedUnitHistoryLines?: (historyLines: string[]) => void;
  onCommittedUnit?: (historyLine: string) => void;
  onDeliveryReceipt?: (receipt: DeliveryReceipt) => void;
  onPlannedDeliveryUnits?: (
    units: ReplyDeliveryPlannedUnit[],
  ) => Promise<ReplyDeliveryPlannedUnit[] | void>;
  onUnitDispatching?: (unit: ReplyDeliveryPlannedUnit) => Promise<void>;
  onUnitReplanned?: (unit: ReplyDeliveryPlannedUnit) => Promise<void>;
  onUnitConfirmed?: (unit: ReplyDeliveryPlannedUnit, receipt: DeliveryReceipt) => Promise<void>;
  onUnitNotSent?: (unit: ReplyDeliveryPlannedUnit, error: unknown) => Promise<void>;
  onUnitOutcomeUnknown?: (unit: ReplyDeliveryPlannedUnit, error: unknown) => Promise<void>;
  onDeliveredModality?: (modality: 'sticker' | 'voice') => void;
  modalityPolicy: ModalityPolicySnapshot | null;
}): Promise<ReplyPlanDeliveryResult> {
  const {
    runtime,
    session,
    stickerState,
    plan,
    sendStrand = sharedReplyTransportSendStrand,
    canSendRecordCache = sharedReplyTransportCanSendRecordCache,
    ttsCapabilityStates = sharedReplyTransportTtsCapabilityStates,
    queueKey,
    beginSend,
    wasInterrupted,
    resolveQuoteTargetMessageId,
    onPlannedUnitHistoryLines,
    onCommittedUnit,
    onDeliveryReceipt,
    onPlannedDeliveryUnits,
    onUnitDispatching,
    onUnitReplanned,
    onUnitConfirmed,
    onUnitNotSent,
    onUnitOutcomeUnknown,
    onDeliveredModality,
    modalityPolicy,
  } = args;
  const explicitVoiceRequested = modalityPolicy?.voiceReason === 'explicit_request';
  const explicitStickerRequested = modalityPolicy?.stickerReason === 'explicit_request';
  const historyText = renderDeliveredReplyPlanHistoryText(plan);
  if (!isReplyChatPlatform(session.platform) || !session.channelId) {
    throw new Error('reply plan delivery requires a QQ or sandbox session with channelId.');
  }

  const preparedVoice = await prepareVoiceDeliveries({
    runtime,
    plan,
    bot: session.bot as OneBotBotLike,
    canSendRecordCache,
    ttsCapabilityStates,
    explicitVoiceRequested,
  });
  const preparedSticker = await prepareStickerDeliveries({
    stickerState,
    plan: preparedVoice.effectivePlan,
    explicitStickerRequested,
  });
  const effectivePlan = preparedSticker.effectivePlan;
  const outboundPlan = buildOutboundMessagePlanFromReplyPlan(effectivePlan);
  if (!outboundPlan.segments.length) {
    return { status: 'failed_before_send', historyText: '' };
  }

  const bot = session.bot as OneBotBotLike;
  const effectiveHistoryText = renderDeliveredReplyPlanHistoryText(effectivePlan, preparedSticker.preparedByRaw) || historyText;
  const plannedUnitHistoryLines = buildPlannedUnitHistoryLines({
    outboundPlan,
    preparedVoiceByRaw: preparedVoice.preparedByRaw,
    preparedStickerByRaw: preparedSticker.preparedByRaw,
  });
  let plannedDeliveryUnits = buildPlannedDeliveryUnits({
    outboundPlan,
    historyLines: plannedUnitHistoryLines,
    preparedVoiceByRaw: preparedVoice.preparedByRaw,
    preparedStickerByRaw: preparedSticker.preparedByRaw,
  });
  onPlannedUnitHistoryLines?.(plannedUnitHistoryLines);
  const durablePlannedUnits = await onPlannedDeliveryUnits?.(plannedDeliveryUnits);
  if (durablePlannedUnits) {
    if (durablePlannedUnits.length !== plannedDeliveryUnits.length) {
      throw new Error('reply delivery checkpoint returned a mismatched unit count.');
    }
    plannedDeliveryUnits = durablePlannedUnits;
  }
  let hasConfirmedDelivery = false;
  let deliveryHistoryChanged = false;
  const deliveredModalities = new Set<ExplicitReplyModality>();
  const resolveCompletedDelivery = (completedHistoryText: string): ReplyPlanDeliveryResult => {
    try {
      assertExplicitModalityInvariant(modalityPolicy, {
        stage: 'delivery',
        deliveredModalities: [...deliveredModalities],
      });
    } catch (error) {
      if (!(error instanceof ExplicitModalityInvariantError)) throw error;
      return {
        status: 'failed_semantic',
        historyText: completedHistoryText,
        semanticFailure: error,
      };
    }
    return {
      status: 'delivered',
      historyText: completedHistoryText,
    };
  };
  let sendAbortSignal: AbortSignal | null = null;
  let activeDeliveryUnit: ReplyDeliveryPlannedUnit | null = null;
  let activeUnitSendAttempted = false;
  let hasUnknownDeliveryOutcome = false;
  const readActiveDeliveryUnit = (): ReplyDeliveryPlannedUnit | null => activeDeliveryUnit;
  const committedHistoryLines: string[] = [];
  const wasSendAborted = () => (sendAbortSignal as AbortSignal | null)?.aborted === true;
  const sendTask = async () => {
    sendAbortSignal = beginSend?.() ?? null;
    if (beginSend && !sendAbortSignal) {
      return;
    }

    const { sendWhole, sendLine } = createBotMessageDispatchers(bot, session.channelId!, session);
    await dispatchOutboundMessagePlan(outboundPlan, async (segment) => {
      const unitIndex = outboundPlan.segments.indexOf(segment);
      const plannedDeliveryUnit = plannedDeliveryUnits[unitIndex];
      if (!plannedDeliveryUnit) {
        throw new Error(`reply delivery unit ${unitIndex} was not prepared.`);
      }
      await onUnitDispatching?.(plannedDeliveryUnit);
      activeDeliveryUnit = plannedDeliveryUnit;
      activeUnitSendAttempted = false;
      const confirmDeliveryUnit = async (
        receipt: DeliveryReceipt,
        confirmedUnit: ReplyDeliveryPlannedUnit = plannedDeliveryUnit,
      ) => {
        await onUnitConfirmed?.(confirmedUnit, receipt);
        activeDeliveryUnit = null;
        activeUnitSendAttempted = false;
      };
      const historyLine = plannedUnitHistoryLines[unitIndex] ?? '';
      const quoteTargetMessageId = resolveQuoteTargetMessageId?.(segment.kind !== 'voice-block') ?? null;
      if (segment.kind === 'text-line') {
        activeUnitSendAttempted = true;
        const receipt = requireDeliveryReceipt(
          await sendLine(createQuotedMessageContent(segment.content, quoteTargetMessageId)),
        );
        await confirmDeliveryUnit(receipt);
        hasConfirmedDelivery = true;
        onDeliveryReceipt?.(receipt);
        if (historyLine) {
          committedHistoryLines.push(historyLine);
          onCommittedUnit?.(historyLine);
        }
        return;
      }

      if (segment.kind === 'message-block') {
        activeUnitSendAttempted = true;
        const receipt = requireDeliveryReceipt(
          await sendWhole(createQuotedMessageContent(createMessageMessageContent(segment), quoteTargetMessageId)),
        );
        await confirmDeliveryUnit(receipt);
        hasConfirmedDelivery = true;
        onDeliveryReceipt?.(receipt);
        if (historyLine) {
          committedHistoryLines.push(historyLine);
          onCommittedUnit?.(historyLine);
        }
        return;
      }

      if (segment.kind === 'structured-block') {
        activeUnitSendAttempted = true;
        const receipt = requireDeliveryReceipt(
          await sendWhole(createQuotedMessageContent(h.text(segment.content), quoteTargetMessageId)),
        );
        await confirmDeliveryUnit(receipt);
        hasConfirmedDelivery = true;
        onDeliveryReceipt?.(receipt);
        if (historyLine) {
          committedHistoryLines.push(historyLine);
          onCommittedUnit?.(historyLine);
        }
        return;
      }

      if (segment.kind === 'sticker-block') {
        const prepared = preparedSticker.preparedByRaw.get(segment.raw);
        if (!prepared) {
          throw new Error('missing_prepared_sticker');
        }

        activeUnitSendAttempted = true;
        const receipt = requireDeliveryReceipt(
          await sendWhole(createQuotedMessageContent(h.image(prepared.buffer, prepared.mime), quoteTargetMessageId)),
        );
        await confirmDeliveryUnit(receipt);
        hasConfirmedDelivery = true;
        onDeliveryReceipt?.(receipt);
        deliveredModalities.add('sticker');
        onDeliveredModality?.('sticker');
        if (historyLine) {
          committedHistoryLines.push(historyLine);
          onCommittedUnit?.(historyLine);
        }
        return;
      }

      if (segment.kind === 'image-block') {
        activeUnitSendAttempted = true;
        const receipt = requireDeliveryReceipt(
          await sendWhole(createQuotedMessageContent(h.image(segment.assetRef), quoteTargetMessageId)),
        );
        await confirmDeliveryUnit(receipt);
        hasConfirmedDelivery = true;
        onDeliveryReceipt?.(receipt);
        if (historyLine) {
          committedHistoryLines.push(historyLine);
          onCommittedUnit?.(historyLine);
        }
        return;
      }

      const prepared = preparedVoice.preparedByRaw.get(segment.raw);
      if (!prepared) {
        throw new Error('missing_prepared_voice');
      }

      let receipt: DeliveryReceipt;
      try {
        activeUnitSendAttempted = true;
        receipt = requireDeliveryReceipt(await sendWhole(h.audio(createAudioDataUri(prepared.wav))));
      } catch (error) {
        if (
          error instanceof ReplyDeliveryReceiptError
          || !explicitVoiceRequested
          || isOneBotRpcTransportUnavailableError(error)
          || !isAuthoritativeOneBotActionRejection(error)
        ) {
          throw error;
        }
        const failure: VoiceOutputFailure = {
          code: 'voice_delivery_rpc',
          stage: 'delivery',
          operation: 'onebot.send_record',
          ...extractOneBotFailureDetails(error),
        };
        const failureText = formatVoiceOutputFailure(failure);
        logger.warn(
          'explicit voice delivery failed: operation=%s code=%s providerCode=%s httpStatus=%s error=%s',
          failure.operation,
          failure.code,
          failure.providerCode ?? '<none>',
          failure.httpStatus == null ? '<none>' : String(failure.httpStatus),
          (error as Error).message,
        );
        const fallbackUnit: ReplyDeliveryPlannedUnit = {
          index: plannedDeliveryUnit.index,
          kind: 'text-line',
          payload: { content: failureText },
          historyText: failureText,
          persistToHistory: true,
        };
        await onUnitReplanned?.(fallbackUnit);
        activeDeliveryUnit = fallbackUnit;
        activeUnitSendAttempted = true;
        const failureReceipt = await sendFailureReply(session, failureText);
        await confirmDeliveryUnit(failureReceipt, fallbackUnit);
        hasConfirmedDelivery = true;
        deliveryHistoryChanged = true;
        onDeliveryReceipt?.(failureReceipt);
        committedHistoryLines.push(failureText);
        onCommittedUnit?.(failureText);
        return;
      }
      await confirmDeliveryUnit(receipt);
      hasConfirmedDelivery = true;
      onDeliveryReceipt?.(receipt);
      deliveredModalities.add('voice');
      onDeliveredModality?.('voice');
      if (historyLine) {
        committedHistoryLines.push(historyLine);
        onCommittedUnit?.(historyLine);
      }
    }, {
      abortSignal: sendAbortSignal ?? undefined,
    });
  };

  try {
    if (queueKey) {
      await sendStrand.run(queueKey, sendTask);
    } else {
      await sendTask();
    }
  } catch (error) {
    let deliveryError = error;
    const committedHistoryText = committedHistoryLines.join('\n').trim();
    const blockedDeliveryUnit = readActiveDeliveryUnit();
    if (blockedDeliveryUnit && isOneBotContentBlockedError(deliveryError)) {
      const blockedFallbackText = buildContentBlockedFallbackText(session);
      const fallbackUnit: ReplyDeliveryPlannedUnit = {
        index: blockedDeliveryUnit.index,
        kind: 'text-line',
        payload: { content: blockedFallbackText },
        historyText: blockedFallbackText,
        persistToHistory: true,
      };
      try {
        await onUnitReplanned?.(fallbackUnit);
        activeDeliveryUnit = fallbackUnit;
        activeUnitSendAttempted = true;
        const fallbackReceipt = await sendFailureReply(session, blockedFallbackText);
        await onUnitConfirmed?.(fallbackUnit, fallbackReceipt);
        activeDeliveryUnit = null;
        onDeliveryReceipt?.(fallbackReceipt);
        onPlannedUnitHistoryLines?.([blockedFallbackText]);
        onCommittedUnit?.(blockedFallbackText);
        return resolveCompletedDelivery(blockedFallbackText);
      } catch (fallbackError) {
        deliveryError = fallbackError;
        logger.warn('content blocked reply replacement failed: %s', (fallbackError as Error).message);
      }
    }
    const unresolvedDeliveryUnit = readActiveDeliveryUnit();
    if (unresolvedDeliveryUnit) {
      const knownNotSent = !activeUnitSendAttempted || isOneBotRpcTransportUnavailableError(deliveryError);
      if (knownNotSent) {
        await onUnitNotSent?.(unresolvedDeliveryUnit, deliveryError);
      } else {
        hasUnknownDeliveryOutcome = true;
        await onUnitOutcomeUnknown?.(unresolvedDeliveryUnit, deliveryError);
      }
      activeDeliveryUnit = null;
      activeUnitSendAttempted = false;
    }
    const errorMessage = (deliveryError as Error).message;
    if (hasUnknownDeliveryOutcome) {
      logger.warn('reply plan delivery outcome is unknown: %s', errorMessage);
      return { status: 'outcome_unknown', historyText: committedHistoryText };
    }
    if (wasSendAborted() || wasInterrupted?.()) {
      return { status: 'interrupted', historyText: committedHistoryText };
    }
    if (deliveryError instanceof ReplyDeliveryReceiptError) {
      logger.warn('reply plan delivery receipt validation failed: %s', errorMessage);
      return hasConfirmedDelivery
        ? { status: 'failed_after_partial_send', historyText: committedHistoryText }
        : { status: 'failed_before_send', historyText: '' };
    }
    if (isOneBotRpcTransportUnavailableError(deliveryError)) {
      logger.warn('reply plan delivery skipped because onebot rpc transport is unavailable: %s', errorMessage);
      return hasConfirmedDelivery
        ? { status: 'failed_after_partial_send', historyText: committedHistoryText }
        : { status: 'transport_unavailable', historyText: committedHistoryText };
    }
    logger.warn('reply plan delivery failed: %s', errorMessage);
    if (hasConfirmedDelivery) {
      return { status: 'failed_after_partial_send', historyText: committedHistoryText };
    }
    return { status: 'failed_before_send', historyText: '' };
  }

  if ((beginSend && !sendAbortSignal) || wasSendAborted() || wasInterrupted?.()) {
    return { status: 'interrupted', historyText: committedHistoryLines.join('\n').trim() };
  }

  const finalHistoryText = deliveryHistoryChanged
    ? committedHistoryLines.join('\n').trim()
    : effectiveHistoryText;
  return resolveCompletedDelivery(finalHistoryText);
}

export async function deliverReplyPlan(args: {
  runtime: RuntimeConfig;
  session: SessionWithVoiceState;
  stickerState: StickerCapabilityState | null;
  plan: ReplyTransportPlan;
  replyRuntime: ReplyRuntime;
  runId: string;
  deliveryCheckpointStore: ReplyDeliveryCheckpointStore;
  deliveryCheckpoint: ReplyDeliveryCheckpointRecord;
  onDeliveredModality?: (modality: 'sticker' | 'voice') => void;
  modalityPolicy: ModalityPolicySnapshot;
}): Promise<ReplyPlanDeliveryResult> {
  const {
    runtime,
    session,
    stickerState,
    plan,
    replyRuntime,
    runId,
    deliveryCheckpointStore,
    deliveryCheckpoint,
    onDeliveredModality,
    modalityPolicy,
  } = args;
  return deliverReplyPlanCore({
    runtime,
    session,
    stickerState,
    plan,
    queueKey: resolveReplyQueueKey(session),
    beginSend: () => {
      const signal = replyRuntime.beginSending(runId);
      if (!signal || !replyRuntime.isCurrentRun(runId)) {
        return null;
      }
      return signal;
    },
    wasInterrupted: () => replyRuntime.wasInterrupted(runId),
    resolveQuoteTargetMessageId: (supports) => replyRuntime.consumeFirstReplyQuote(runId, supports),
    onPlannedUnitHistoryLines: (historyLines) => replyRuntime.setPlannedUnitHistory(runId, historyLines),
    onCommittedUnit: (historyLine) => replyRuntime.recordCommittedUnit(runId, historyLine),
    onPlannedDeliveryUnits: async (units) => {
      return deliveryCheckpointStore.appendPlannedUnits(deliveryCheckpoint, units);
    },
    onUnitDispatching: async (unit) => {
      await deliveryCheckpointStore.beginUnit(deliveryCheckpoint, unit.index);
    },
    onUnitReplanned: async (unit) => {
      await deliveryCheckpointStore.replaceDispatchingUnit(deliveryCheckpoint, unit);
    },
    onUnitConfirmed: async (unit, receipt) => {
      await deliveryCheckpointStore.confirmUnit(deliveryCheckpoint, unit, receipt);
    },
    onUnitNotSent: async (_unit, error) => {
      await deliveryCheckpointStore.cancelDispatchingUnit(deliveryCheckpoint, error);
    },
    onUnitOutcomeUnknown: async (_unit, error) => {
      await deliveryCheckpointStore.markOutcomeUnknown(deliveryCheckpoint, error);
    },
    onDeliveredModality,
    modalityPolicy,
  });
}

export async function deliverStandaloneReplyPlan(args: {
  runtime: RuntimeConfig;
  session: SessionWithVoiceState;
  plan: ReplyTransportPlan;
  modalityPolicy: ModalityPolicySnapshot | null;
}): Promise<ReplyPlanDeliveryResult & {
  receipts: DeliveryReceipt[];
  deliveredModalities: Array<'sticker' | 'voice'>;
}> {
  const receipts: DeliveryReceipt[] = [];
  const deliveredModalities: Array<'sticker' | 'voice'> = [];
  const result = await deliverReplyPlanCore({
    runtime: args.runtime,
    session: args.session,
    stickerState: args.session.state?.qqSticker ?? null,
    plan: args.plan,
    queueKey: resolveReplyQueueKey(args.session),
    modalityPolicy: args.modalityPolicy,
    onDeliveredModality: (modality) => {
      deliveredModalities.push(modality);
    },
    onDeliveryReceipt: (receipt) => {
      receipts.push(receipt);
    },
  });
  return {
    ...result,
    receipts,
    deliveredModalities,
  };
}
