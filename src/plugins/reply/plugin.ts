import { nativeOutputForDelivery } from './native-output.js';
import '../../shared/chatluna-init.js';
import { readReplyProviderHttpFailure } from './provider-failure.js';
import { resolveNativeToolMask } from './native-tools.js';
import { fileUploadReceipt } from './delivery/file-receipt.js';
import { randomUUID } from 'node:crypto';
import {
  Context,
  h,
  Logger,
  type Session,
} from 'koishi';
import { type StickerCapabilityState } from '../sticker/index.js';
import { buildVoiceFailureReply } from './voice/tts.js';
import {
  downloadIncomingAudio,
  extractFirstIncomingVoice,
  mergeVoiceInputText,
  transcribeAudio,
} from '../../shared/voice/index.js';
import {
  createKeyedStrandRunner,
  resolveReplyActorKey,
  resolveReplyQueueKey,
} from '../../shared/outbound/index.js';
import { beginPromptAssemblyTurn } from '../../shared/prompt-context/index.js';
import { resolveChatLunaRoomLike } from '../../shared/chatluna-conversation.js';
import { normalizeReplyChatMode } from '../../shared/reply-chat-mode.js';
import { StructuredReplyCompilerError, StructuredReplyEmptyModelOutputError } from './pipeline/compiler.js';
import { ReplyOrchestratorService } from './pipeline/orchestrator.js';
import { buildReplyTurnInput, normalizeReplyRouteHint } from './pipeline/context-builder.js';
import { buildModelReplyOutputContract } from '../../shared/llm/index.js';
import { CanonicalModelBindingResolver, type ResolvedModelTarget } from '../../model-config/index.js';
import { type TurnInput } from './pipeline/types.js';
import { ReplyRuntime, type ReplyRunMode, type ReplyRuntimeRoomLike } from './runtime/index.js';
import {
  isExplicitVoiceRequest,
  isExclusiveVoiceRequest,
  ModalityDirector,
  type ModalityPolicySnapshot,
} from './modality/director.js';
import { ModalityPreferenceStore, registerModalityPreferenceTable } from './modality/preference-store.js';
import { ReplyArtifactRegistry } from './modality/artifact-registry.js';
import {
  assertExplicitModalityInvariant,
  ExplicitModalityInvariantError,
} from './modality/explicit-invariant.js';
import { migrateDeliveryMarkers } from './delivery/migrate-native-history.js';
import { registerNativeChat, prepareNativeInput, compressNativeHistory } from './native-chat.js';
import { ownsQqReplyTransport } from './native-invocation.js';
import { reconcileNativeHistory } from './native-history.js';
import {
  replyFinalizerRequestRegistry,
} from './finalizer/tool.js';
import {
  ReplyDeliveryCheckpointStore,
  registerReplyDeliveryCheckpointTable,
  type ReplyDeliveryCheckpointRecord,
} from './delivery/checkpoint-store.js';
import { recoverReplyDeliveryCheckpoints } from './delivery/recovery.js';
import { DialogueContributors } from './dialogue/contributors.js';
import { registerTurnMetadata } from './prompt/turn-metadata.js';
import type { DialogueTurn } from '../../types/dialogue.js';
import { isReplyChatPlatform } from '../../shared/session/index.js';
import { assertVoiceRuntimeConfig, toRuntimeConfig, type Config } from './config.js';
import {
  applyPreparedTurnInput,
  applyReplyOutputContract,
  applyReplyTurnInputMetadata,
  buildTurnCapabilitySnapshot,
  canSessionUseMention,
  ensureReplyPluginRoom,
  ensureSupportedStructuredReplyModel,
  injectReplyPromptEnvelope,
  registerReplyTurnStateFragment,
  resolveReplyOutputProtocolFromMessage,
} from './prompt/turn-contract.js';
import {
  closeExplicitModalityInvariantFailure,
  closeVisibleProgress,
  deliverReplyPlan,
  reconcileReplyHistory,
  requireDeliveryReceipt,
  sendFailureReply,
  sharedReplyTransportSendStrand,
} from './delivery/deliver.js';
import {
  getTextInputContent,
  shouldHandleIncomingVoiceInput,
  updateVoiceState,
} from './voice/input-admission.js';
import {
  buildOptimisticPlannedUnitHistoryLines,
  buildReplyTransportPlanFromResolvedActions,
  buildTextOnlyAssistantHistoryText,
  replaceRequestedVoiceWithFailure,
} from './delivery/plan-shaping.js';
import {
  clearReplyRunId,
  collectReplySpeakerIds,
  getReplyRouteState,
  getReplyRunId,
  getReplyTransportState,
  registerReplyRunRequestModelGuard,
  setReplyRequestBoundaryPersistedHandler,
  setReplyRequestModelErrorHandler,
  setReplyRouteState,
  setReplyRunId,
  suppressReplyErrorNotice,
} from './runtime/session-state.js';
import {
  type ChatLunaChainBuilderLike,
  type ChatLunaChainLike,
  type ChatLunaLike,
  type DeliveryReceipt,
  type MiddlewareContextLike,
  type OneBotBotLike,
  type ReplyCapabilitySnapshot,
  type ReplyVoiceServicesLike,
  type SessionWithVoiceState,
} from './types.js';
import {
  INITIAL_TTS_PROBE_DELAY_MS,
  getAuthorizedReplyCapabilitySnapshot,
  getTtsCapabilityState,
  isVoiceOutputConfigured,
  rememberReplyCapabilitySnapshot,
  resolveReplyCapabilitySnapshot,
  runTtsHealthProbe,
  sharedReplyTransportTtsCapabilityStates,
} from './voice/output.js';

const ChatLunaChains = require('koishi-plugin-chatluna/chains') as {
  ChainMiddlewareRunStatus: { STOP: number; CONTINUE: number };
};

const logger = new Logger('qq-voice');
export const name = 'qq-voice';
export const inject = {
  required: ['chatluna', 'database', 'featurePolicy', 'modelConfig', 'naturalTriggerConfig', 'toolPolicy', 'promptFragmentPolicy', 'qqbotAttachment'],
  optional: ['chatluna_web', 'chatluna_agent', 'realtimeWindow', 'qqbotPresets'],
} as const;

function isReplyPlanSessionAvailable(session: Session): boolean {
  return isReplyChatPlatform(session.platform) && Boolean(session.channelId);
}

function resolveDialogueTurn(session: Session, context: MiddlewareContextLike): DialogueTurn | undefined {
  const room = resolveChatLunaRoomLike(context.options);
  const conversationId = room?.conversationId?.trim();
  if (!room || !conversationId || !context.options) return undefined;
  return { session, conversationId, room, options: context.options as DialogueTurn['options'] };
}

export function apply(ctx: Context, config: Config = {}): void {
  const runtime = toRuntimeConfig(config);
  assertVoiceRuntimeConfig(runtime);
  const services = ctx as unknown as ReplyVoiceServicesLike;
  const featurePolicy = services.featurePolicy;
  if (!featurePolicy) {
    throw new Error('qq-voice requires featurePolicy service.');
  }
  const modelConfig = services.modelConfig;
  if (!modelConfig) {
    throw new Error('qq-voice requires modelConfig service.');
  }
  const naturalTriggerConfig = services.naturalTriggerConfig;
  if (!naturalTriggerConfig) {
    throw new Error('qq-voice requires naturalTriggerConfig service.');
  }
  if (!services.toolPolicy) {
    throw new Error('qq-voice requires toolPolicy service.');
  }
  const promptFragmentPolicy = services.promptFragmentPolicy;
  if (!promptFragmentPolicy) {
    throw new Error('qq-voice requires promptFragmentPolicy service.');
  }
  ctx.provide('qqbotVoice');
  ctx.set('qqbotVoice', runtime);
  const dialogue = new DialogueContributors();
  ctx.provide('qqbotDialogue');
  ctx.set('qqbotDialogue', dialogue);
  registerModalityPreferenceTable(ctx.model);
  registerReplyDeliveryCheckpointTable(ctx.model);
  const resolveMainModelTarget = (): ResolvedModelTarget => {
    const resolved = new CanonicalModelBindingResolver(
      modelConfig.getRuntimeSnapshot(),
    ).resolve('main.chat');
    if (!resolved.target) {
      throw new Error('main.chat binding must resolve to a model target.');
    }
    return resolved.target;
  };
  const replyOrchestrator = new ReplyOrchestratorService();
  const replyCapabilitySnapshots = new Map<string, ReplyCapabilitySnapshot>();
  let initialTtsProbeTimer: NodeJS.Timeout | null = null;

  const resolveChatLunaService = (): ChatLunaLike | undefined => {
    const byGetter = typeof (ctx as { get?: (name: string) => unknown }).get === 'function'
      ? ((ctx as { get: (name: string) => unknown }).get('chatluna') as ChatLunaLike | undefined)
      : undefined;
    return byGetter ?? services.chatluna;
  };

  const resolveReplyRunMode = async (session: SessionWithVoiceState): Promise<ReplyRunMode> => {
    const replyInterruptEnabled = await featurePolicy.resolveFeatureEnabled(
      session,
      'replyInterruptEnabled',
    );
    return replyInterruptEnabled ? 'interrupt' : 'queue';
  };

  const replyRuntime = new ReplyRuntime({
    drainOutbound: async (queueKey) => {
      await sharedReplyTransportSendStrand.run(queueKey, async () => undefined);
    },
    collectWindowMs: runtime.replyInterruptCollectWindowMs,
    maxPendingInputs: runtime.replyInterruptMaxPendingInputs,
  });
  const modalityDirector = new ModalityDirector();
  const modalityTurnContexts = new Map<string, {
    policy: ModalityPolicySnapshot;
    stickerState: StickerCapabilityState | null;
  }>();
  const modalityPreferenceStore = new ModalityPreferenceStore(
    services.database,
  );
  const replyDeliveryCheckpointStore = new ReplyDeliveryCheckpointStore(
    services.database,
    Date.now,
  );
  const replyDeliveryCheckpointByRunId = new Map<string, ReplyDeliveryCheckpointRecord>();
  const replyDeliveryCheckpointStrand = createKeyedStrandRunner();
  const activeReplyDeliveryByConversation = new Map<string, {
    runId: string;
    settled: Promise<void>;
    release: () => void;
  }>();
  const artifactRegistry = new ReplyArtifactRegistry();

  const recoverPersistedReplyDeliveries = async (
    conversationId?: string,
  ) => {
    return recoverReplyDeliveryCheckpoints({
      store: replyDeliveryCheckpointStore,
      conversationId,
      reconcileHistory: async (input) => {
        const result = await reconcileNativeHistory(ctx, {
          conversationId: input.conversationId,
          requestId: input.requestId,
        }, input.confirmedVisibleText);
        const { requestBoundaryFound } = result;
        return { requestBoundaryFound };
      },
    });
  };

  const beginReplyDeliveryCheckpoint = async (
    session: SessionWithVoiceState,
    runId: string,
    conversationId: string,
  ): Promise<ReplyDeliveryCheckpointRecord> => {
    return replyDeliveryCheckpointStrand.run(conversationId, async () => {
      const active = activeReplyDeliveryByConversation.get(conversationId);
      if (active) await active.settled;

      await recoverPersistedReplyDeliveries(conversationId);
      const checkpoint = await replyDeliveryCheckpointStore.beginRequest(runId, conversationId);
      let release: () => void = () => {};
      const settled = new Promise<void>((resolve) => {
        release = resolve;
      });
      activeReplyDeliveryByConversation.set(conversationId, { runId, settled, release });
      replyDeliveryCheckpointByRunId.set(runId, checkpoint);
      setReplyRequestBoundaryPersistedHandler(session, async () => {
        await replyDeliveryCheckpointStore.markRequestBoundaryPersisted(checkpoint);
      });
      return checkpoint;
    });
  };

  const requireReplyDeliveryCheckpoint = (runId: string): ReplyDeliveryCheckpointRecord => {
    const checkpoint = replyDeliveryCheckpointByRunId.get(runId);
    if (!checkpoint) {
      throw new Error(`reply delivery checkpoint is missing for ${runId}.`);
    }
    return checkpoint;
  };

  const reconcileReplyDeliveryHistory = async (
    room: Record<string, unknown> | undefined,
    runId: string,
    visibleHistoryText: string,
    allowMissingBoundary = false,
  ): Promise<void> => {
    const checkpoint = requireReplyDeliveryCheckpoint(runId);
    const confirmedSpeech = replyDeliveryCheckpointStore.getConfirmedUnits(checkpoint)
      .filter((unit) => unit.kind === 'speech' || unit.kind === 'file').map((unit) => unit.historyText).join('\n');
    if (confirmedSpeech) {
      visibleHistoryText = [confirmedSpeech, visibleHistoryText].filter(Boolean).join('\n');
    }
    await replyDeliveryCheckpointStore.beginReconciliation(
      checkpoint,
      visibleHistoryText,
    );
    await reconcileReplyHistory(
      ctx,
      room,
      runId,
      visibleHistoryText,
      allowMissingBoundary,
    );
    await replyDeliveryCheckpointStore.markReconciled(checkpoint);
    const run = replyRuntime.getRun(runId);
    if (run && visibleHistoryText.trim()) {
      ctx.emit('qqbot/reply-delivered', {
        runId,
        conversationKey: run.queueKey,
        speakerIds: collectReplySpeakerIds(run.input),
        text: visibleHistoryText,
        deliveredAt: Date.now(),
      });
    }
    await replyDeliveryCheckpointStore.pruneReconciledDiagnostics({
      maxAgeMs: 30 * 24 * 60 * 60 * 1_000,
      maxRecords: 256,
    });
  };

  const finishReplyRun = (
    session: SessionWithVoiceState,
    runId: string,
    requestSettlementError?: unknown,
  ): boolean => {
    modalityDirector.finishTurn(runId);
    modalityTurnContexts.delete(runId);
    replyFinalizerRequestRegistry.finish(runId);
    artifactRegistry.finishRun(runId);
    setReplyRequestModelErrorHandler(session, undefined);
    setReplyRequestBoundaryPersistedHandler(session, undefined);
    const deliveryCheckpoint = replyDeliveryCheckpointByRunId.get(runId);
    replyDeliveryCheckpointByRunId.delete(runId);
    const deliveryConversationId = deliveryCheckpoint?.conversationId ?? '';
    const deliveryGate = activeReplyDeliveryByConversation.get(deliveryConversationId);
    if (deliveryConversationId && deliveryGate?.runId === runId) {
      activeReplyDeliveryByConversation.delete(deliveryConversationId);
      deliveryGate.release();
    }
    if (getReplyRunId(session) === runId) clearReplyRunId(session);
    return replyRuntime.finishRun(runId, requestSettlementError) != null;
  };

  const beginModalityTurn = async (args: {
    session: SessionWithVoiceState;
    runId: string;
    conversationId: string;
    turnInput: TurnInput;
    capability: ReplyCapabilitySnapshot;
  }): Promise<{ policy: ModalityPolicySnapshot; stickerState: StickerCapabilityState | null }> => {
    const active = modalityTurnContexts.get(args.runId);
    if (active) return active;

    const stickerState = args.session.state?.qqSticker ?? null;
    const stickerAvailableCount = stickerState?.availableCount ?? 0;
    const preference = await modalityPreferenceStore.resolveForTurn({
      platform: args.session.platform,
      botSelfId: String(args.session.bot?.selfId ?? '').trim(),
      userId: String(args.session.userId ?? '').trim(),
      conversationId: args.conversationId,
    }, args.turnInput.text);
    const policy = modalityDirector.beginTurn({
      turnId: args.runId,
      conversationKey: args.conversationId,
      input: args.turnInput,
      transport: {
        canVoice: args.capability.canVoice,
        canSticker: stickerAvailableCount > 0,
        stickerAvailableCount,
      },
      preference,
    });
    const context = { policy, stickerState };
    modalityTurnContexts.set(args.runId, context);
    replyFinalizerRequestRegistry.begin(args.runId, {
      canVoice: policy.canVoice || policy.voiceReason === 'explicit_request',
      canMeme: policy.canSticker || policy.stickerReason === 'explicit_request',
      explicitVoiceRequested: policy.voiceReason === 'explicit_request',
      explicitMemeRequested: policy.stickerReason === 'explicit_request',
      hasImageAssetRef: (assetRef) => artifactRegistry.list(args.runId).includes(assetRef),
    });
    return context;
  };

  const disposeNativeChat = registerNativeChat(ctx, {
    say: async (arg, text) => {
        const rawSession = arg.session;
        const replyRunId = arg.requestId;
        const session = rawSession as SessionWithVoiceState;
        const run = replyRuntime.getRun(replyRunId);
        if (!run) return false;
        if (session.platform !== 'onebot' || !session.channelId) {
          throw new Error('Dialogue speech delivery requires a onebot session with channelId.');
        }
        const channelId = session.channelId;
        return sharedReplyTransportSendStrand.run(run.queueKey, async () => {
          const current = replyRuntime.getRun(replyRunId);
          if (!current || current.state !== 'computing' || !replyRuntime.isCurrentRun(replyRunId)) {
            return false;
          }
          const checkpoint = requireReplyDeliveryCheckpoint(replyRunId);
          const [unit] = await replyDeliveryCheckpointStore.appendPlannedUnits(checkpoint, [{
            index: 0,
            kind: 'speech',
            payload: { content: text },
            historyText: text,
            persistToHistory: true,
          }]);
          await replyDeliveryCheckpointStore.beginUnit(checkpoint, unit.index);
          let receipt: DeliveryReceipt;
          try {
            receipt = requireDeliveryReceipt(await session.bot.sendMessage(
              channelId,
              h.text(text).toString(),
              session.guildId,
            ));
          } catch (error) {
            await replyDeliveryCheckpointStore.markOutcomeUnknown(checkpoint, error);
            throw error;
          }
          await replyDeliveryCheckpointStore.confirmUnit(checkpoint, unit, receipt);
          if (!replyRuntime.recordProgressVisibleLine(replyRunId, text)) {
            throw new Error(`Dialogue speech turn ${replyRunId} ended before delivery was recorded.`);
          }
          return true;
        });
    },
    file: async (arg, file) => {
        const session = arg.session as SessionWithVoiceState;
        const runId = arg.requestId;
        const run = replyRuntime.getRun(runId);
        if (!run) return false;
        if (session.platform !== 'onebot' || !session.channelId) throw new Error('File delivery requires a QQ conversation.');
        const channelId = session.channelId;
        return sharedReplyTransportSendStrand.run(run.queueKey, async () => {
          if (!replyRuntime.isCurrentRun(runId) || replyRuntime.getRun(runId)?.state !== 'computing') return false;
          const checkpoint = requireReplyDeliveryCheckpoint(runId);
          const historyText = `[已发送文件：${file.name}]`;
          const [unit] = await replyDeliveryCheckpointStore.appendPlannedUnits(checkpoint, [{
            index: 0, kind: 'file', payload: file, historyText, persistToHistory: true,
          }]);
          await replyDeliveryCheckpointStore.beginUnit(checkpoint, unit.index);
          let receipt: DeliveryReceipt;
          try {
            receipt = fileUploadReceipt(await session.bot.sendMessage(channelId, h.file(file.url, { title: file.name }).toString(), session.guildId), runId, unit.index);
          } catch (error) {
            await replyDeliveryCheckpointStore.markOutcomeUnknown(checkpoint, error);
            throw error;
          }
          // OneBot file uploads acknowledge success without a chat message id.
          await replyDeliveryCheckpointStore.confirmUnit(checkpoint, unit, receipt);
          if (!replyRuntime.recordProgressVisibleLine(runId, historyText)) throw new Error('File upload completed after the active turn ended.');
          return true;
        });
    },
    observe: (runId, tool, output) => artifactRegistry.registerObservation(runId, tool, output),
  });

  ctx.middleware(
    async (rawSession, next) => {
      const session = rawSession as SessionWithVoiceState;
      if (session.platform !== 'onebot') return next();
      if (!session.userId || session.userId === session.bot?.selfId) return next();
      if (!session.content || !extractFirstIncomingVoice(session.content)) return next();
      const admitted = await shouldHandleIncomingVoiceInput({
        runtime,
        naturalTriggerConfig,
        session,
      });
      if (!admitted) return next();

      const bot = session.bot as OneBotBotLike;
      try {
        const downloaded = await downloadIncomingAudio(session, runtime, bot);
        const transcript = await transcribeAudio(runtime, downloaded);

        if (!transcript.text) {
          await sendFailureReply(session, buildVoiceFailureReply('empty', runtime.inputMaxSeconds));
          return;
        }

        if (transcript.durationMs > runtime.inputMaxSeconds * 1000) {
          await sendFailureReply(session, buildVoiceFailureReply('too-long', runtime.inputMaxSeconds));
          return;
        }

        const originalText = getTextInputContent(session);
        const merged = mergeVoiceInputText(originalText, transcript.text);
        updateVoiceState(session, {
          transcript: transcript.text,
          durationMs: transcript.durationMs,
          source: downloaded.source,
        });

        session.content = merged;
        return next();
      } catch (error) {
        logger.warn('voice input handling failed: %s', (error as Error).message);
        await sendFailureReply(session, buildVoiceFailureReply('broken', runtime.inputMaxSeconds));
        return;
      }
    },
    true,
  );

  ctx.middleware(
    async (rawSession, next) => {
      const session = rawSession as SessionWithVoiceState;
      if (!isReplyPlanSessionAvailable(session)) return next();
      if (!session.userId || session.userId === session.bot?.selfId) return next();

      const snapshot = await resolveReplyCapabilitySnapshot({
        runtime,
        session,
        voiceOutputEnabled: runtime.outputEnabled,
        requireFreshVoiceCapability: isExplicitVoiceRequest(getTextInputContent(session)),
      });
      rememberReplyCapabilitySnapshot(session, snapshot, replyCapabilitySnapshots);
      return next();
    },
    true,
  );

  let replyRuntimeMiddlewaresRegistered = false;

  const ensureReplyRuntimeMiddlewaresRegistered = (): boolean => {
    if (replyRuntimeMiddlewaresRegistered) return true;
    const chatluna = resolveChatLunaService();
    const chain = chatluna?.chatChain as ChatLunaChainLike | undefined;
    if (!chatluna || !chain?.middleware) {
      return false;
    }
    if (!chatluna.contextManager) {
      throw new Error('reply runtime requires chatluna.contextManager.');
    }

    const { CONTINUE, STOP } = ChatLunaChains.ChainMiddlewareRunStatus;

    /** Queues the reply run and rewrites the input; only QQ reply turns that need an answer get a run. */
    const startReplyRun = async (session: SessionWithVoiceState, context: MiddlewareContextLike): Promise<number> => {
      if (!ownsQqReplyTransport(context.options?.invocation)) return CONTINUE;
      if (!isReplyPlanSessionAvailable(session)) return CONTINUE;
      if (!session.userId || session.userId === session.bot?.selfId) return CONTINUE;
      suppressReplyErrorNotice(session);
      getReplyTransportState(session).nativeContext = context;

      const room = resolveChatLunaRoomLike(context.options) as ReplyRuntimeRoomLike | undefined;
      const conversationId = room?.conversationId?.trim();
      const queueKey = resolveReplyQueueKey(session);
      const actorKey = resolveReplyActorKey(session);
      if (!room || !conversationId || !queueKey || !actorKey) return CONTINUE;
      ensureReplyPluginRoom(room);
      ensureSupportedStructuredReplyModel(resolveMainModelTarget());
      const turnInput = buildReplyTurnInput(session, room, context.options?.inputMessage);
      applyReplyTurnInputMetadata(context.options?.inputMessage, turnInput);
      const routeHint = normalizeReplyRouteHint(normalizeReplyChatMode((room as { chatMode?: unknown }).chatMode));
      const orchestration = await replyOrchestrator.handle(turnInput, session, { routeHint });
      setReplyRouteState(session, orchestration.route);
      if (orchestration.status === 'no_reply') return STOP;

      const runMode = await resolveReplyRunMode(session);
      const runId = `qqreply:${randomUUID()}`;
      const prepared = await replyRuntime.prepareRun({
        runId,
        queueKey,
        actorKey,
        conversationId,
        room,
        mode: runMode,
        input: turnInput,
      });
      if (prepared.action === 'stop') return STOP;
      try {
        if (!prepared.run) {
          throw new Error('reply runtime prepare returned continue without a run.');
        }
        await beginReplyDeliveryCheckpoint(session, runId, conversationId);
        applyPreparedTurnInput(session, context, prepared.run.input, prepared.inputTextSpeakerTagged);
        applyReplyTurnInputMetadata(context.options?.inputMessage, prepared.run.input);
        beginPromptAssemblyTurn(conversationId, { turnId: runId });
        registerReplyTurnStateFragment(conversationId, prepared.continuationContext);
        setReplyRunId(session, runId);
        registerReplyRunRequestModelGuard({
          session,
          runId,
          conversationId,
          requestSignal: replyRuntime.getRequestSignal(runId),
          finishRun: (error) => finishReplyRun(session, runId, error),
          normalizeHistory: (visibleText, allowMissingBoundary) => reconcileReplyDeliveryHistory(
            room,
            runId,
            visibleText,
            allowMissingBoundary,
          ),
        });
        if (context.options) {
          const requestSignal = replyRuntime.getRequestSignal(runId);
          if (!requestSignal) {
            throw new Error(`reply runtime has no request signal for run ${runId}.`);
          }
          context.options.messageId = runId;
          context.options.requestSignal = requestSignal;
        }
      } catch (error) {
        finishReplyRun(session, runId);
        throw error;
      }
      return CONTINUE;
    };

    /** Voice and sticker availability the model may plan with this turn. */
    const resolveTurnCapability = async (session: SessionWithVoiceState): Promise<ReplyCapabilitySnapshot> => {
      suppressReplyErrorNotice(session);
      const snapshot =
        getAuthorizedReplyCapabilitySnapshot(session, replyCapabilitySnapshots) ??
        (await resolveReplyCapabilitySnapshot({
          runtime,
          session,
          voiceOutputEnabled: runtime.outputEnabled,
          requireFreshVoiceCapability: isExplicitVoiceRequest(getTextInputContent(session)),
        }));
      rememberReplyCapabilitySnapshot(session, snapshot, replyCapabilitySnapshots);
      return snapshot;
    };

    /** Compiles the turn's prompt envelope, output contract and native invocation. */
    const compileReplyPrompt = async (args: {
      session: SessionWithVoiceState;
      context: MiddlewareContextLike;
      room: ReplyRuntimeRoomLike;
      conversationId: string;
      runId: string;
      route: 'agent';
      capability: ReplyCapabilitySnapshot;
    }): Promise<void> => {
      const { session, context, room, conversationId, runId, route, capability } = args;
      const chatlunaService = resolveChatLunaService();
      if (!chatlunaService) {
        throw new Error('reply prompt compiler requires the chatluna service.');
      }
      ensureReplyPluginRoom(room);
      const mainModelTarget = resolveMainModelTarget();
      ensureSupportedStructuredReplyModel(mainModelTarget);

      const turnInput = buildReplyTurnInput(session, room, context.options?.inputMessage);
      applyReplyTurnInputMetadata(context.options?.inputMessage, turnInput);
      const { policy: modalityPolicy, stickerState } = await beginModalityTurn({
        session,
        runId,
        conversationId,
        turnInput,
        capability,
      });
      const turnCapabilitySnapshot = buildTurnCapabilitySnapshot(
        session,
        capability,
        modalityPolicy,
        stickerState,
        artifactRegistry.list(runId),
      );
      const schemaCapabilitySnapshot = {
        canMention: canSessionUseMention(session),
        canVoice: turnCapabilitySnapshot.canVoice,
        voiceOutputLanguage: runtime.voiceOutputLanguage,
        canSticker: turnCapabilitySnapshot.canSticker,
        stickerIntentHints: turnCapabilitySnapshot.stickerIntentHints ?? [],
      };
      const replyOutputContract = buildModelReplyOutputContract({
        execution: 'dialogue',
        canonicalModel: mainModelTarget.canonicalModel,
        model: mainModelTarget.model,
        canVoice: schemaCapabilitySnapshot.canVoice,
        canMeme: schemaCapabilitySnapshot.canSticker,
        stickerIntentHints: schemaCapabilitySnapshot.stickerIntentHints,
        voiceOutputLanguage: schemaCapabilitySnapshot.voiceOutputLanguage,
      });
      injectReplyPromptEnvelope({
        chatluna: chatlunaService,
        conversationId,
        turnContext: {
          input: turnInput,
          policySnapshot: {
            route,
            toolRouteProfile: route,
          },
          capabilitySnapshot: turnCapabilitySnapshot,
          continuationContext: null,
        },
        outputProtocol: replyOutputContract.protocol,
      });
      if (context.options) {
        context.options.invocation = {
          requestId: runId, delivery: 'capture', source: { kind: 'qqbot' },
          variables: {}, signal: replyRuntime.getRequestSignal(runId) ?? undefined, persist: true,
          toolMask: await resolveNativeToolMask(ctx, session, route, { conversationId, chatMode: 'plugin' }),
        };
        context.options.messageId = runId;
      }
      applyReplyOutputContract(context.options?.inputMessage, {
        modelTarget: mainModelTarget,
        capabilitySnapshot: schemaCapabilitySnapshot,
        replyOutputContract,
      });
      await prepareNativeInput(ctx, session, conversationId, context.options!.inputMessage as never, runId);
    };

    /** Speaker-aware compression before the request; ChatLuna's own compression remains the fallback. */
    const compressReplyHistory = async (runId: string, conversationId: string): Promise<void> => {
      try {
        await compressNativeHistory(ctx, conversationId);
      } catch (error) {
        const providerFailure = readReplyProviderHttpFailure(error);
        logger.warn(
          'speaker-aware history compression failed: runId=%s conversationId=%s error=%s httpStatus=%s providerCode=%s',
          runId,
          conversationId,
          error instanceof Error ? error.message : String(error ?? 'unknown error'),
          String(providerFailure?.httpStatus ?? '<none>'),
          providerFailure?.providerCode ?? '<none>',
        );
      }
    };

    /**
     * Everything a chat turn does before ChatLuna's native request, in order:
     * ingest contributors, the reply run, turn metadata and context contributors, then for
     * agent-routed reply runs the capability, prompt, stale-run check and history compression.
     */
    const runReplyTurn = async (session: SessionWithVoiceState, context: MiddlewareContextLike): Promise<number> => {
      const dialogueTurn = resolveDialogueTurn(session, context);
      if (dialogueTurn) await dialogue.ingest(dialogueTurn);
      if (await startReplyRun(session, context) === STOP) return STOP;

      const runId = getReplyRunId(session);
      try {
        if (dialogueTurn) {
          await registerTurnMetadata(dialogueTurn, { promptFragmentPolicy, presets: services.qqbotPresets });
          await dialogue.contextualize(dialogueTurn);
        }
        const route = getReplyRouteState(session);
        const room = resolveChatLunaRoomLike(context.options) as ReplyRuntimeRoomLike | undefined;
        const conversationId = room?.conversationId?.trim();
        if (!runId || route !== 'agent' || !room || !conversationId) return CONTINUE;

        const capability = await resolveTurnCapability(session);
        await compileReplyPrompt({ session, context, room, conversationId, runId, route, capability });
        if (!replyRuntime.isCurrentRun(runId)) {
          if (context.options) context.options.responseMessage = null;
          finishReplyRun(session, runId);
          return STOP;
        }
        await compressReplyHistory(runId, conversationId);
        return CONTINUE;
      } catch (error) {
        if (runId) finishReplyRun(session, runId);
        throw error;
      }
    };

    const turnBuilder = chain.middleware('qqbot_reply_turn', async (rawSession, rawContext) => (
      runReplyTurn(rawSession as SessionWithVoiceState, rawContext as MiddlewareContextLike)
    ), ctx) as ChatLunaChainBuilderLike;
    turnBuilder.after('read_chat_message');
    turnBuilder.after('resolve_conversation');
    turnBuilder.after('resolve_model');
    turnBuilder.after('message_delay');
    turnBuilder.before('lifecycle-handle_command');

    const executorBuilder = chain.middleware('qqbot_reply_plan_executor', async (rawSession, rawContext) => {
        const session = rawSession as SessionWithVoiceState;
        const context = rawContext as MiddlewareContextLike;
        if (!ownsQqReplyTransport(context.options?.invocation)) return ChatLunaChains.ChainMiddlewareRunStatus.CONTINUE;
        if (!isReplyPlanSessionAvailable(session)) return ChatLunaChains.ChainMiddlewareRunStatus.CONTINUE;
        if (!session.userId || session.userId === session.bot?.selfId) {
          return ChatLunaChains.ChainMiddlewareRunStatus.CONTINUE;
        }
        suppressReplyErrorNotice(session);

        const responseMessage = context.options?.finalResponseMessage
          ? nativeOutputForDelivery(context.options.finalResponseMessage)
          : context.options?.responseMessage;
        if (!responseMessage) {
          const unfinishedRunId = getReplyRunId(session);
          if (unfinishedRunId) {
            const unfinishedRoom = resolveChatLunaRoomLike(context.options) as ReplyRuntimeRoomLike | undefined;
            try {
              await reconcileReplyDeliveryHistory(unfinishedRoom, unfinishedRunId, '');
              finishReplyRun(session, unfinishedRunId);
            } catch (error) {
              finishReplyRun(session, unfinishedRunId, error);
              throw error;
            }
          }
          return ChatLunaChains.ChainMiddlewareRunStatus.CONTINUE;
        }
        await ctx.parallel('qqbot/validate-final-reply', session);
        let runId = getReplyRunId(session);
        let room: ReplyRuntimeRoomLike | undefined;
        let conversationId: string | undefined;
        let runMode: ReplyRunMode;
        try {
          room = resolveChatLunaRoomLike(context.options) as ReplyRuntimeRoomLike | undefined;
          conversationId = room?.conversationId?.trim();
          ensureReplyPluginRoom(room);
          ensureSupportedStructuredReplyModel(resolveMainModelTarget());
          runMode = await resolveReplyRunMode(session);
          if (!runId) {
            const queueKey = resolveReplyQueueKey(session);
            const actorKey = resolveReplyActorKey(session);
            if (!room || !conversationId || !queueKey || !actorKey) {
              if (context.options) {
                context.options.responseMessage = null;
              }
              return ChatLunaChains.ChainMiddlewareRunStatus.STOP;
            }
            runId = `qqreply:${randomUUID()}`;
            const prepared = await replyRuntime.prepareRun({
              runId,
              queueKey,
              actorKey,
              conversationId,
              room,
              mode: runMode,
              input: buildReplyTurnInput(session, room, context.options?.inputMessage),
            });
            if (prepared.action === 'stop') {
              if (context.options) {
                context.options.responseMessage = null;
              }
              return ChatLunaChains.ChainMiddlewareRunStatus.STOP;
            }
            if (!prepared.run) {
              throw new Error('reply runtime executor prepare returned continue without a run.');
            }
            await beginReplyDeliveryCheckpoint(session, runId, conversationId);
            applyPreparedTurnInput(session, context, prepared.run.input, prepared.inputTextSpeakerTagged);
            applyReplyTurnInputMetadata(context.options?.inputMessage, prepared.run.input);
            setReplyRunId(session, runId);
            const guardedRunId = runId;
            registerReplyRunRequestModelGuard({
              session,
              runId: guardedRunId,
              conversationId,
              requestSignal: replyRuntime.getRequestSignal(guardedRunId),
              finishRun: (error) => finishReplyRun(session, guardedRunId, error),
              normalizeHistory: (visibleText, allowMissingBoundary) => reconcileReplyDeliveryHistory(
                room,
                guardedRunId,
                visibleText,
                allowMissingBoundary,
              ),
            });
          }
        } catch (error) {
          if (runId) finishReplyRun(session, runId);
          throw error;
        }
        if (!replyRuntime.isCurrentRun(runId)) {
          if (context.options) {
            context.options.responseMessage = null;
          }
          try {
            await reconcileReplyDeliveryHistory(room, runId, '');
            finishReplyRun(session, runId);
          } catch (error) {
            finishReplyRun(session, runId, error);
            throw error;
          }
          return ChatLunaChains.ChainMiddlewareRunStatus.STOP;
        }

        let executorError: unknown;
        try {
          const turnInput = buildReplyTurnInput(session, room, context.options?.inputMessage);
          applyReplyTurnInputMetadata(context.options?.inputMessage, turnInput);
          const routeHint = normalizeReplyRouteHint(normalizeReplyChatMode((room as { chatMode?: unknown }).chatMode));
          const queueKey = resolveReplyQueueKey(session);
          const actorKey = resolveReplyActorKey(session);

          const snapshot =
            getAuthorizedReplyCapabilitySnapshot(session, replyCapabilitySnapshots) ??
            (await resolveReplyCapabilitySnapshot({
              runtime,
              session,
              voiceOutputEnabled: runtime.outputEnabled,
              requireFreshVoiceCapability: isExplicitVoiceRequest(turnInput.text),
            }));
          rememberReplyCapabilitySnapshot(session, snapshot, replyCapabilitySnapshots);
          if (!conversationId) {
            throw new Error('reply plan executor requires conversationId.');
          }
          const { policy: modalityPolicy, stickerState } = await beginModalityTurn({
            session,
            runId,
            conversationId,
            turnInput,
            capability: snapshot,
          });
          const turnCapabilitySnapshot = buildTurnCapabilitySnapshot(
            session,
            snapshot,
            modalityPolicy,
            stickerState,
            artifactRegistry.list(runId),
          );
          const outputProtocol = resolveReplyOutputProtocolFromMessage(context.options?.inputMessage);
          let orchestration;
          try {
            orchestration = await replyOrchestrator.handle(turnInput, session, {
              responseMessage,
              outputProtocol,
              capabilitySnapshot: turnCapabilitySnapshot,
              continuationContext: null,
              routeHint,
            });
          } catch (error) {
            if (!(error instanceof StructuredReplyCompilerError || error instanceof StructuredReplyEmptyModelOutputError)) {
              throw error;
            }
            const diagnostic = error.diagnostic;
            logger.error(
              'reply plan executor suppressed structured model failure: runId=%s conversationId=%s messageId=%s queueKey=%s actorKey=%s failureKind=%s requestMode=%s providerOutputTokens=%s toolCallCount=%s toolCallChunkCount=%s functionCallPresent=%s rawOutputKind=%s rawTextLength=%s outputProtocol=%s protocolErrorCode=%s protocolErrorLine=%s rawTextPreview=%j',
              runId,
              conversationId ?? '<unknown>',
              String(session.messageId ?? '<unknown>'),
              queueKey ?? '<unknown>',
              actorKey ?? '<unknown>',
              diagnostic.failureKind,
              diagnostic.requestMode ?? '<unknown>',
              diagnostic.providerOutputTokens == null ? '<unknown>' : String(diagnostic.providerOutputTokens),
              String(diagnostic.messageToolCallCount),
              String(diagnostic.toolCallChunkCount),
              diagnostic.functionCallPresent ? 'true' : 'false',
              diagnostic.rawOutputKind,
              String(diagnostic.rawTextLength),
              diagnostic.outputProtocol,
              diagnostic.protocolErrorCode ?? '<none>',
              diagnostic.protocolErrorLine == null ? '<none>' : String(diagnostic.protocolErrorLine),
              diagnostic.rawTextPreview,
            );
            const progressClosed = await closeVisibleProgress({
              session,
              replyRuntime,
              runId,
              deliveryCheckpointStore: replyDeliveryCheckpointStore,
              deliveryCheckpoint: requireReplyDeliveryCheckpoint(runId),
              message: '刚才没整理好，麻烦你再问我一次。',
              normalizeHistory: (visibleText) => reconcileReplyDeliveryHistory(room, runId, visibleText),
            });
            if (!progressClosed) {
              await reconcileReplyDeliveryHistory(room, runId, '');
            }
            if (context.options) {
              context.options.responseMessage = null;
            }
            return ChatLunaChains.ChainMiddlewareRunStatus.STOP;
          }

          try {
            if (orchestration.status === 'no_reply' || orchestration.status === 'ready') {
              assertExplicitModalityInvariant(modalityPolicy, {
                stage: 'orchestration',
                reply: orchestration.status === 'ready' ? orchestration.reply : null,
              });
            }
          } catch (error) {
            if (!(error instanceof ExplicitModalityInvariantError)) throw error;
            await closeExplicitModalityInvariantFailure({
              session,
              replyRuntime,
              runId,
              deliveryCheckpointStore: replyDeliveryCheckpointStore,
              deliveryCheckpoint: requireReplyDeliveryCheckpoint(runId),
              failure: error,
              capability: snapshot,
              stickerState,
              normalizeHistory: (visibleText) => reconcileReplyDeliveryHistory(room, runId, visibleText),
            });
            if (context.options) context.options.responseMessage = null;
            return ChatLunaChains.ChainMiddlewareRunStatus.STOP;
          }

          if (orchestration.status === 'no_reply') {
            await reconcileReplyDeliveryHistory(room, runId, '');
            if (context.options) {
              context.options.responseMessage = null;
            }
            return ChatLunaChains.ChainMiddlewareRunStatus.STOP;
          }
          if (orchestration.status !== 'ready') {
            throw new Error(`reply v2 orchestrator expected ready status, got ${orchestration.status}.`);
          }
          if (orchestration.actions.length === 1 && orchestration.actions[0]?.kind === 'no_reply') {
            await reconcileReplyDeliveryHistory(room, runId, '');
            if (context.options) {
              context.options.responseMessage = null;
            }
            return ChatLunaChains.ChainMiddlewareRunStatus.STOP;
          }

          const plannedTransport = buildReplyTransportPlanFromResolvedActions(orchestration.actions);
          const executablePlan = modalityPolicy.voiceReason === 'explicit_request' && !snapshot.canVoice
            ? replaceRequestedVoiceWithFailure(
                plannedTransport,
                snapshot.voiceFailure ?? {
                  code: 'tts_health_pending',
                  stage: 'health_probe',
                  operation: 'tts.healthz',
                },
                !isExclusiveVoiceRequest(turnInput.text),
              )
            : plannedTransport;
          replyRuntime.setPlannedUnitHistory(runId, buildOptimisticPlannedUnitHistoryLines(executablePlan));
          if (!replyRuntime.completeCompute(runId)) {
            if (context.options) {
              context.options.responseMessage = null;
            }
            return ChatLunaChains.ChainMiddlewareRunStatus.STOP;
          }

          const result = await deliverReplyPlan({
            runtime,
            session,
            stickerState,
            plan: executablePlan,
            replyRuntime,
            runId,
            deliveryCheckpointStore: replyDeliveryCheckpointStore,
            deliveryCheckpoint: requireReplyDeliveryCheckpoint(runId),
            onDeliveredModality: (modality) => modalityDirector.recordDelivered(runId, modality),
            modalityPolicy,
          });

          if (result.status === 'failed_semantic' && !result.historyText) {
            await closeExplicitModalityInvariantFailure({
              session,
              replyRuntime,
              runId,
              deliveryCheckpointStore: replyDeliveryCheckpointStore,
              deliveryCheckpoint: requireReplyDeliveryCheckpoint(runId),
              failure: result.semanticFailure,
              capability: snapshot,
              stickerState,
              normalizeHistory: (visibleText) => reconcileReplyDeliveryHistory(room, runId, visibleText),
            });
            if (context.options) context.options.responseMessage = null;
            return ChatLunaChains.ChainMiddlewareRunStatus.STOP;
          }

          if (result.status === 'failed_before_send' || result.status === 'transport_unavailable') {
            if (context.options) {
              context.options.responseMessage = null;
            }
          } else if (context.options) {
            context.options.responseMessage = null;
          }

          const visibleHistoryText = result.status === 'transport_unavailable'
            ? ''
            : buildTextOnlyAssistantHistoryText(result.historyText, outputProtocol);
          await reconcileReplyDeliveryHistory(room, runId, visibleHistoryText);

          if (result.status === 'failed_before_send') {
            return ChatLunaChains.ChainMiddlewareRunStatus.STOP;
          }
          if (result.status === 'transport_unavailable') {
            return ChatLunaChains.ChainMiddlewareRunStatus.STOP;
          }
          if (result.status === 'outcome_unknown') {
            return ChatLunaChains.ChainMiddlewareRunStatus.STOP;
          }
          if (result.status === 'failed_semantic') {
            return ChatLunaChains.ChainMiddlewareRunStatus.STOP;
          }

          return result.status === 'failed_after_partial_send'
            ? ChatLunaChains.ChainMiddlewareRunStatus.STOP
            : ChatLunaChains.ChainMiddlewareRunStatus.CONTINUE;
        } catch (error) {
          executorError = error;
          throw error;
        } finally {
          finishReplyRun(session, runId, executorError);
        }
      }, ctx) as ChatLunaChainBuilderLike;
    executorBuilder.after('request_conversation');
    executorBuilder.before('censor');
    replyRuntimeMiddlewaresRegistered = true;
    return true;
  };

  ctx.on('ready', async () => {
    ensureReplyRuntimeMiddlewaresRegistered();
    await migrateDeliveryMarkers(ctx);
    const recovery = await recoverPersistedReplyDeliveries();
    if (recovery.scanned > 0) {
      logger.warn(
        'recovered %d interactive reply delivery checkpoint(s): reconciled=%d outcomeUnknown=%d.',
        recovery.scanned,
        recovery.reconciled,
        recovery.outcomeUnknown,
      );
    }

    if (isVoiceOutputConfigured(runtime)) {
      const ttsState = getTtsCapabilityState(runtime, sharedReplyTransportTtsCapabilityStates);
      ttsState.failureBackoffUntil = Math.max(ttsState.failureBackoffUntil, Date.now() + INITIAL_TTS_PROBE_DELAY_MS);
      initialTtsProbeTimer = setTimeout(() => {
        void runTtsHealthProbe(runtime, ttsState, true).catch((error) => {
          logger.warn('initial tts health probe failed: %s', (error as Error).message);
        });
      }, INITIAL_TTS_PROBE_DELAY_MS);
    }

  });

  ctx.on('chatluna/chat-chain-added', () => {
    ensureReplyRuntimeMiddlewaresRegistered();
  });

  ctx.on('dispose', async () => {
    if (initialTtsProbeTimer) {
      clearTimeout(initialTtsProbeTimer);
      initialTtsProbeTimer = null;
    }
    disposeNativeChat();
  });
}
