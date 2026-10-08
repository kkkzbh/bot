import { Logger, type Session } from 'koishi';
import { normalizeVoiceSynthesisText } from './tts.js';
import { resolveReplyQueueKey } from '../../../shared/outbound/index.js';
import { type RuntimeConfig } from '../config.js';
import type { VoiceOutputLanguage } from '../../../shared/voice/language.js';
import { extractOneBotFailureDetails } from '../delivery/onebot-errors.js';
import { getReplyCapabilitySnapshot, setReplyCapabilitySnapshot } from '../runtime/session-state.js';
import {
  type OneBotBotLike,
  type ReplyCapabilitySnapshot,
  type SessionWithVoiceState,
  type TtsCapabilityState,
  type VoiceOutputFailure,
} from '../types.js';

const logger = new Logger('qq-voice');

const TTS_PROBE_TURN_INTERVAL = 12;
const TTS_PROBE_TIME_INTERVAL_MS = 45_000;
const TTS_PROBE_FAILURE_BACKOFF_MS = 10_000;
const TTS_PROBE_TIMEOUT_MS = 5_000;
export const INITIAL_TTS_PROBE_DELAY_MS = 15_000;
const VOICE_WORD_SEGMENTER =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('zh', { granularity: 'word' })
    : null;
export const sharedReplyTransportCanSendRecordCache = new Map<string, boolean>();
export const sharedReplyTransportTtsCapabilityStates = new Map<string, TtsCapabilityState>();

export function resetSharedReplyTransportCapabilityCaches(): void {
  sharedReplyTransportCanSendRecordCache.clear();
  sharedReplyTransportTtsCapabilityStates.clear();
}

export class VoiceOutputError extends Error {
  constructor(readonly failure: VoiceOutputFailure, message: string) {
    super(message);
    this.name = 'VoiceOutputError';
  }
}

export function createAuthHeaders(apiKey: string): Record<string, string> {
  const token = apiKey.trim();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export function readProviderCode(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const nested = record.error && typeof record.error === 'object' && !Array.isArray(record.error)
    ? record.error as Record<string, unknown>
    : null;
  const candidate = record.code ?? record.error_code ?? nested?.code ?? nested?.error_code;
  if (typeof candidate !== 'string' && typeof candidate !== 'number') return undefined;
  const normalized = String(candidate).trim();
  return normalized ? normalized.slice(0, 80) : undefined;
}

async function readHttpFailure(response: Response): Promise<{ providerCode?: string; detail?: string }> {
  const body = (await response.text()).slice(0, 8_192).trim();
  if (!body) return {};
  try {
    const payload = JSON.parse(body);
    const providerCode = readProviderCode(payload);
    const textLimit = Array.isArray(payload?.detail) && payload.detail.find((issue: any) =>
      issue?.type === 'string_too_long' && issue.loc?.[0] === 'body' && issue.loc?.[1] === 'text'
      && Number.isInteger(issue.ctx?.max_length) && issue.ctx.max_length > 0);
    return {
      providerCode,
      ...(textLimit ? { detail: `语音文本最多 ${textLimit.ctx.max_length} 个字符，请缩短后重试。` } : {}),
    };
  } catch {
    return {};
  }
}

export interface VoiceSynthesisInput {
  text: string;
  style: 'white' | 'black';
  language: VoiceOutputLanguage;
}

export async function synthesizeVoice(
  runtime: Pick<RuntimeConfig, 'ttsBaseUrl' | 'ttsApiKey' | 'synthTimeoutMs'>,
  input: VoiceSynthesisInput,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (!runtime.ttsBaseUrl) {
    throw new VoiceOutputError({
      code: 'tts_not_configured',
      stage: 'configuration',
      operation: 'tts.synthesize',
    }, 'TTS synthesis is not configured.');
  }

  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, runtime.synthTimeoutMs);

  try {
    const response = await fetch(`${runtime.ttsBaseUrl}/synthesize`, {
      method: 'POST',
      headers: {
        ...createAuthHeaders(runtime.ttsApiKey),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        text: input.text,
        speaker: 'sakiko',
        style: input.style,
        language: input.language,
        format: 'wav',
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const { providerCode, detail } = await readHttpFailure(response);
      throw new VoiceOutputError({
        code: 'tts_synthesis_http',
        stage: 'synthesis',
        operation: 'tts.synthesize',
        httpStatus: response.status,
        ...(providerCode ? { providerCode } : {}),
      }, `${detail ? `${detail} ` : ''}TTS synthesis failed with HTTP ${response.status}${providerCode ? ` (${providerCode})` : ''}.`);
    }

    return new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    if (error instanceof VoiceOutputError) throw error;
    if (timedOut) {
      throw new VoiceOutputError({
        code: 'tts_synthesis_timeout',
        stage: 'synthesis',
        operation: 'tts.synthesize',
      }, `TTS synthesis timed out after ${runtime.synthTimeoutMs} ms.`);
    }
    throw new VoiceOutputError({
      code: 'tts_synthesis_transport',
      stage: 'synthesis',
      operation: 'tts.synthesize',
    }, `TTS synthesis transport failed: ${(error as Error).message}`);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

export function createAudioDataUri(bytes: Uint8Array): string {
  return `data:audio/wav;base64,${Buffer.from(bytes).toString('base64')}`;
}

export function countVoiceWords(text: string): number {
  const normalized = normalizeVoiceSynthesisText(text);
  if (!normalized) return 0;

  if (VOICE_WORD_SEGMENTER) {
    let count = 0;
    for (const segment of VOICE_WORD_SEGMENTER.segment(normalized)) {
      if (segment.isWordLike) count += 1;
    }
    if (count > 0) return count;
  }

  return normalized.split(/\s+/).filter(Boolean).length;
}

export function estimateWavDurationMs(bytes: Uint8Array): number | null {
  if (bytes.byteLength < 44) return null;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const readChunkId = (offset: number): string => Buffer.from(bytes.subarray(offset, offset + 4)).toString('ascii');

  if (readChunkId(0) !== 'RIFF' || readChunkId(8) !== 'WAVE') {
    return null;
  }

  const byteRate = view.getUint32(28, true);
  if (!byteRate) return null;

  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const chunkId = readChunkId(offset);
    const chunkSize = view.getUint32(offset + 4, true);
    if (chunkId === 'data') {
      return Math.round((chunkSize / byteRate) * 1000);
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }

  return null;
}

export async function ensureCanSendRecord(
  bot: OneBotBotLike,
  capabilityCache: Map<string, boolean>,
  force = false,
): Promise<boolean> {
  const cacheKey = `${bot.platform ?? 'onebot'}:${bot.selfId ?? 'default'}`;
  if (!force && capabilityCache.get(cacheKey) === true) {
    return true;
  }

  if (typeof bot.internal?._request !== 'function') {
    capabilityCache.delete(cacheKey);
    throw new VoiceOutputError({
      code: 'platform_capability_rpc',
      stage: 'platform_capability',
      operation: 'onebot.can_send_record',
    }, 'onebot can_send_record transport is unavailable: _request is not a function.');
  }

  let result = false;
  try {
    result = (await bot.internal?.canSendRecord?.()) ?? false;
  } catch (error) {
    if (/_request is not a function/i.test((error as Error).message)) {
      capabilityCache.delete(cacheKey);
      throw new VoiceOutputError({
        code: 'platform_capability_rpc',
        stage: 'platform_capability',
        operation: 'onebot.can_send_record',
      }, `onebot can_send_record transport is unavailable: ${(error as Error).message}`);
    }

    capabilityCache.delete(cacheKey);
    const details = extractOneBotFailureDetails(error);
    throw new VoiceOutputError({
      code: 'platform_capability_rpc',
      stage: 'platform_capability',
      operation: 'onebot.can_send_record',
      ...details,
    }, `onebot can_send_record failed: ${(error as Error).message}`);
  }

  if (result) capabilityCache.set(cacheKey, true);
  else capabilityCache.delete(cacheKey);
  return result;
}

/** Probes the bot again and records the answer in the cache reply deliveries consult. */
export function refreshCanSendRecord(bot: OneBotBotLike): Promise<boolean> {
  return ensureCanSendRecord(bot, sharedReplyTransportCanSendRecordCache, true);
}

export function isVoiceOutputConfigured(runtime: RuntimeConfig): boolean {
  return Boolean(runtime.ttsBaseUrl);
}

export function rememberReplyCapabilitySnapshot(
  session: SessionWithVoiceState,
  snapshot: ReplyCapabilitySnapshot,
  replyCapabilitySnapshots: Map<string, ReplyCapabilitySnapshot>,
): void {
  setReplyCapabilitySnapshot(session, snapshot);
  const queueKey = resolveReplyQueueKey(session);
  if (queueKey) {
    replyCapabilitySnapshots.set(queueKey, snapshot);
  }
}

export function getAuthorizedReplyCapabilitySnapshot(
  session: Session,
  replyCapabilitySnapshots: Map<string, ReplyCapabilitySnapshot>,
): ReplyCapabilitySnapshot | undefined {
  const sessionSnapshot = getReplyCapabilitySnapshot(session as SessionWithVoiceState);
  if (sessionSnapshot) return sessionSnapshot;

  const queueKey = resolveReplyQueueKey(session);
  if (!queueKey) return undefined;
  return replyCapabilitySnapshots.get(queueKey);
}

export function getTtsCapabilityState(
  runtime: RuntimeConfig,
  ttsCapabilityStates: Map<string, TtsCapabilityState>,
): TtsCapabilityState {
  const cacheKey = runtime.ttsBaseUrl || 'disabled';
  const existing = ttsCapabilityStates.get(cacheKey);
  if (existing) return existing;

  const created: TtsCapabilityState = {
    lastKnownHealthy: null,
    lastProbeAt: 0,
    lastProbeTurn: 0,
    turnCounter: 0,
    pendingProbe: null,
    failureBackoffUntil: 0,
    lastFailure: null,
  };
  ttsCapabilityStates.set(cacheKey, created);
  return created;
}

export function updateTtsCapabilityObservation(
  state: TtsCapabilityState,
  healthy: boolean,
  failure: VoiceOutputFailure | null = null,
): void {
  const now = Date.now();
  state.lastKnownHealthy = healthy;
  state.lastProbeAt = now;
  state.lastProbeTurn = state.turnCounter;
  state.failureBackoffUntil = healthy ? 0 : now + TTS_PROBE_FAILURE_BACKOFF_MS;
  state.lastFailure = healthy ? null : failure;
}

function isTtsProbeDue(state: TtsCapabilityState, now = Date.now()): boolean {
  if (!state.lastProbeAt) return true;
  if (state.turnCounter - state.lastProbeTurn >= TTS_PROBE_TURN_INTERVAL) return true;
  return now - state.lastProbeAt >= TTS_PROBE_TIME_INTERVAL_MS;
}

export async function runTtsHealthProbe(
  runtime: RuntimeConfig,
  state: TtsCapabilityState,
  force = false,
): Promise<boolean> {
  if (!runtime.ttsBaseUrl) return false;
  if (!force && state.pendingProbe) return state.pendingProbe;
  if (!force && state.failureBackoffUntil > Date.now()) {
    return state.lastKnownHealthy === true;
  }

  const task = (async () => {
    const previouslyHealthy = state.lastKnownHealthy;
    let healthy = false;
    let failure: VoiceOutputFailure | null = null;
    let detail = '';
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, Math.min(runtime.synthTimeoutMs, TTS_PROBE_TIMEOUT_MS));

    try {
      const response = await fetch(`${runtime.ttsBaseUrl}/healthz`, {
        method: 'GET',
        headers: createAuthHeaders(runtime.ttsApiKey),
        signal: controller.signal,
      });
      healthy = response.ok;
      if (!healthy) {
        const { providerCode } = await readHttpFailure(response);
        detail = `HTTP ${response.status}${providerCode ? ` ${providerCode}` : ''}`;
        failure = {
          code: 'tts_health_http',
          stage: 'health_probe',
          operation: 'tts.healthz',
          httpStatus: response.status,
          ...(providerCode ? { providerCode } : {}),
        };
      }
    } catch (error) {
      detail = timedOut ? 'timeout' : (error as Error).message;
      healthy = false;
      failure = {
        code: timedOut ? 'tts_health_timeout' : 'tts_health_transport',
        stage: 'health_probe',
        operation: 'tts.healthz',
      };
    } finally {
      clearTimeout(timer);
    }

    updateTtsCapabilityObservation(state, healthy, failure);
    // Probes repeat while TTS is down; log only when availability changes.
    if (healthy && previouslyHealthy === false) logger.info('tts health probe recovered.');
    if (!healthy && previouslyHealthy !== false) logger.warn('tts health probe failed: %s', detail);
    return healthy;
  })().finally(() => {
    if (state.pendingProbe === task) {
      state.pendingProbe = null;
    }
  });

  state.pendingProbe = task;
  return task;
}

export async function resolveReplyCapabilitySnapshot(args: {
  runtime: RuntimeConfig;
  session: SessionWithVoiceState;
  canSendRecordCache?: Map<string, boolean>;
  ttsCapabilityStates?: Map<string, TtsCapabilityState>;
  voiceOutputEnabled?: boolean;
  requireFreshVoiceCapability?: boolean;
}): Promise<ReplyCapabilitySnapshot> {
  const {
    runtime,
    session,
    canSendRecordCache = sharedReplyTransportCanSendRecordCache,
    ttsCapabilityStates = sharedReplyTransportTtsCapabilityStates,
    voiceOutputEnabled = false,
    requireFreshVoiceCapability = false,
  } = args;
  const snapshot: ReplyCapabilitySnapshot = {
    canMultiline: true,
    canVoice: false,
    voiceOutputLanguage: runtime.voiceOutputLanguage,
    source: 'cached',
    refreshedAt: Date.now(),
    voiceFailure: null,
  };

  if (!voiceOutputEnabled) {
    snapshot.voiceFailure = {
      code: 'feature_disabled',
      stage: 'policy',
      operation: 'voice.output_policy',
    };
    return snapshot;
  }
  if (!isVoiceOutputConfigured(runtime)) {
    snapshot.voiceFailure = {
      code: 'tts_not_configured',
      stage: 'configuration',
      operation: 'tts.synthesize',
    };
    return snapshot;
  }

  const bot = session.bot as OneBotBotLike;
  let canSendRecord = false;
  try {
    canSendRecord = await ensureCanSendRecord(
      bot,
      canSendRecordCache,
      requireFreshVoiceCapability,
    );
  } catch (error) {
    if (!(error instanceof VoiceOutputError)) throw error;
    logger.warn(
      'onebot voice capability probe failed: operation=%s code=%s providerCode=%s error=%s',
      error.failure.operation,
      error.failure.code,
      error.failure.providerCode ?? '<none>',
      error.message,
    );
    snapshot.voiceFailure = error.failure;
    return snapshot;
  }
  if (!canSendRecord) {
    snapshot.voiceFailure = {
      code: 'platform_record_unsupported',
      stage: 'platform_capability',
      operation: 'onebot.can_send_record',
    };
    return snapshot;
  }

  const ttsState = getTtsCapabilityState(runtime, ttsCapabilityStates);
  ttsState.turnCounter += 1;
  const due = isTtsProbeDue(ttsState, snapshot.refreshedAt);

  if (requireFreshVoiceCapability) {
    try {
      await runTtsHealthProbe(runtime, ttsState, true);
    } catch (error) {
      logger.warn('blocking tts probe failed: %s', (error as Error).message);
    }
  }

  if (due && snapshot.refreshedAt >= ttsState.failureBackoffUntil && !ttsState.pendingProbe) {
    void runTtsHealthProbe(runtime, ttsState).catch((error) => {
      logger.warn('background tts probe failed: %s', (error as Error).message);
    });
  }

  snapshot.canVoice = ttsState.lastKnownHealthy === true;
  snapshot.voiceFailure = snapshot.canVoice
    ? null
    : ttsState.lastFailure ?? {
        code: 'tts_health_pending',
        stage: 'health_probe',
        operation: 'tts.healthz',
      };
  return snapshot;
}
