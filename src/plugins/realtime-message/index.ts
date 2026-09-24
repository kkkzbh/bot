import { Context, Logger, Schema, type Session } from 'koishi';
import type { FeaturePolicyServiceLike } from '../../types/feature-policy.js';
import type { RuntimeConfig as VoiceRuntimeConfig } from '../reply/index.js';
import {
  buildGroupScopeKey,
  buildRealtimeModalities,
  buildSessionSnapshot,
  collectImageUrls,
  discardRealtimeMessageForSession,
  normalizeMessageText,
  realtimeMessageCache,
  resolveSessionVoiceTranscript,
  resolveSpeakerName,
} from './cache.js';
import { createRealtimeWindow } from './window.js';
import { registerRealtimeMessageTools } from './tool.js';
import type { RealtimeMessageEntry, RealtimeMessageSessionLike } from './types.js';
import {
  downloadIncomingAudio,
  extractFirstIncomingVoice,
  isVoiceInputRuntimeAvailable,
  transcribeAudio,
  type OneBotVoiceBotLike,
} from '../shared/voice/index.js';
export { buildGroupScopeKey, discardRealtimeMessageForSession, realtimeMessageCache };

const logger = new Logger('realtime-message');

export const name = 'realtime-message';
export const inject = { required: ['chatluna', 'featurePolicy'] } as const;

export interface Config {
  tokenBudget?: number;
}

export const Config: Schema<Config> = Schema.object({
  tokenBudget: Schema.natural().min(1).default(6000).description('每次激活接入的近期群聊 token 预算。'),
});

interface RuntimeConfig {
  tokenBudget: number;
}

function requireNaturalConfig(config: Config, key: keyof Config): number {
  const value = config[key];
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 1) {
    throw new Error(`实时消息配置缺失或非法：${String(key)}。`);
  }
  return Math.floor(parsed);
}

function toRuntimeConfig(config: Config): RuntimeConfig {
  return {
    tokenBudget: requireNaturalConfig(config, 'tokenBudget'),
  };
}

function resolveMessageId(value: unknown): string | null {
  const normalized = typeof value === 'string' ? value.trim() : '';
  return normalized || null;
}

async function resolveRealtimeFeatureEnabled(
  featurePolicy: FeaturePolicyServiceLike,
  session: Session,
): Promise<boolean> {
  if (session.isDirect) return false;
  return featurePolicy.resolveFeatureEnabled(session, 'QQBOT_REALTIME_MESSAGE_ENABLED');
}

async function resolveVoiceInputFeatureEnabled(
  featurePolicy: FeaturePolicyServiceLike,
  session: Session,
): Promise<boolean> {
  return featurePolicy.resolveFeatureEnabled(session, 'QQ_VOICE_INPUT_ENABLED');
}

async function captureRealtimeEntry(
  session: Session & RealtimeMessageSessionLike,
  featurePolicy: FeaturePolicyServiceLike,
  voiceRuntime: Readonly<VoiceRuntimeConfig>,
): Promise<RealtimeMessageEntry | null> {
  const groupScopeKey = buildGroupScopeKey(session);
  if (!groupScopeKey) return null;

  const userId = typeof session.userId === 'string' ? session.userId.trim() : '';
  if (!userId || userId === session.bot?.selfId) return null;

  const text = normalizeMessageText(session);
  const imageUrls = collectImageUrls(session);
  const cachedTranscript = resolveSessionVoiceTranscript(session);
  const hasVoiceInput = Boolean(cachedTranscript || extractFirstIncomingVoice(String(session.content ?? '')));
  let voiceTranscript = cachedTranscript || '';

  if (hasVoiceInput && !voiceTranscript) {
    const voiceFeatureEnabled = await resolveVoiceInputFeatureEnabled(featurePolicy, session);
    if (!voiceFeatureEnabled || !isVoiceInputRuntimeAvailable(voiceRuntime)) {
      return null;
    }

    try {
      const downloaded = await downloadIncomingAudio(session, voiceRuntime, session.bot as OneBotVoiceBotLike);
      const transcript = await transcribeAudio(voiceRuntime, downloaded);
      if (!transcript.text) return null;
      if (transcript.durationMs > voiceRuntime.inputMaxSeconds * 1000) {
        return null;
      }
      voiceTranscript = transcript.text;
    } catch (error) {
      logger.warn(
        'skip realtime voice capture for message %s: %s',
        resolveMessageId(session.messageId) ?? 'unknown',
        (error as Error).message,
      );
      return null;
    }
  }

  const modalities = buildRealtimeModalities({
    text,
    imageUrls,
    voiceTranscript,
  });
  if (!modalities.length) return null;

  return {
    messageId: resolveMessageId(session.messageId),
    groupScopeKey,
    userId,
    speakerName: resolveSpeakerName(session, userId),
    capturedAt: Date.now(),
    modalities,
    text,
    imageUrls,
    voiceTranscript: voiceTranscript || null,
    sessionSnapshot: buildSessionSnapshot(session),
  };
}

export function apply(ctx: Context, config: Config = {}): void {
  const runtime = toRuntimeConfig(config);
  const serviceCtx = ctx as Context & { chatluna: Parameters<typeof registerRealtimeMessageTools>[0]['chatluna'] };
  const featurePolicy = serviceCtx.featurePolicy;
  if (!featurePolicy) {
    throw new Error('realtime-message requires featurePolicy service.');
  }
  ctx.provide('realtimeWindow');
  ctx.set('realtimeWindow', createRealtimeWindow(runtime.tokenBudget,
    (session) => resolveRealtimeFeatureEnabled(featurePolicy, session)));
  const toolDisposers = registerRealtimeMessageTools(serviceCtx, {
    resolveRealtimeEnabled: (session) => resolveRealtimeFeatureEnabled(featurePolicy, session),
  });

  // Publish the window first: reply consumes it and provides the voice service.
  ctx.inject(['qqbotVoice'], (voiceCtx) => {
    voiceCtx.middleware(async (rawSession, next) => {
      const session = rawSession as Session & RealtimeMessageSessionLike;
      const groupScopeKey = buildGroupScopeKey(session);
      if (!groupScopeKey) return next();
      if (!session.userId || session.userId === session.bot?.selfId) return next();

      const featureEnabled = await resolveRealtimeFeatureEnabled(featurePolicy, session);
      if (!featureEnabled) {
        realtimeMessageCache.clearGroup(groupScopeKey);
        return next();
      }

      const entry = await captureRealtimeEntry(session, featurePolicy, voiceCtx.qqbotVoice);
      if (entry) {
        realtimeMessageCache.append(groupScopeKey, entry);
      }

      return next();
    });
  });

  ctx.on('dispose', () => {
    for (const dispose of toolDisposers) dispose();
    realtimeMessageCache.clear();
  });
}
