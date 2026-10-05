import { readReplyProviderHttpFailure } from '../provider-failure.js';
import { Logger } from 'koishi';
import { type ReplyRoute, type TurnInput } from '../pipeline/types.js';
import { ReplyRunCancellationError } from './index.js';
import {
  type ReplyCapabilitySnapshot,
  type ReplyTransportState,
  type ReplyV2State,
  type SessionWithVoiceState,
} from '../types.js';

const logger = new Logger('qq-voice');

export function getReplyTransportState(session: SessionWithVoiceState): ReplyTransportState {
  const current = session.state ?? {};
  const transportState = current.qqReplyTransport ?? {};
  current.qqReplyTransport = transportState;
  session.state = current;
  return transportState;
}

export function getReplyCapabilitySnapshot(session: SessionWithVoiceState): ReplyCapabilitySnapshot | undefined {
  return session.state?.qqReplyTransport?.capabilitySnapshot;
}

export function setReplyCapabilitySnapshot(session: SessionWithVoiceState, snapshot: ReplyCapabilitySnapshot): void {
  getReplyTransportState(session).capabilitySnapshot = snapshot;
}

export function getReplyRunId(session: SessionWithVoiceState): string | undefined {
  const runId = session.state?.qqReplyTransport?.runId;
  return typeof runId === 'string' && runId.trim() ? runId.trim() : undefined;
}

/** The users a reply answers: the trigger speaker plus every speaker tagged in an aggregated input. */
export function collectReplySpeakerIds(input: TurnInput): string[] {
  const tagged = Array.from(input.text.matchAll(/\[speaker_id=([^\s\]]+)/g), (match) => match[1]!);
  return [...new Set([input.userId, ...tagged])];
}

export function setReplyRunId(session: SessionWithVoiceState, runId: string): void {
  getReplyTransportState(session).runId = runId;
}

export function clearReplyRunId(session: SessionWithVoiceState): void {
  const transportState = session.state?.qqReplyTransport;
  if (!transportState) return;
  delete transportState.runId;
}

export function suppressReplyErrorNotice(session: SessionWithVoiceState): void {
  getReplyTransportState(session).suppressErrorNotice = true;
}

export function setReplyRequestModelErrorHandler(
  session: SessionWithVoiceState,
  handler: ReplyTransportState['handleRequestModelError'],
): void {
  const transportState = getReplyTransportState(session);
  if (handler) {
    transportState.handleRequestModelError = handler;
    return;
  }
  delete transportState.handleRequestModelError;
}

export function setReplyRequestBoundaryPersistedHandler(
  session: SessionWithVoiceState,
  handler: ReplyTransportState['handleRequestBoundaryPersisted'],
): void {
  const transportState = getReplyTransportState(session);
  if (handler) {
    transportState.handleRequestBoundaryPersisted = handler;
    return;
  }
  delete transportState.handleRequestBoundaryPersisted;
}

export function registerReplyRunRequestModelGuard(args: {
  session: SessionWithVoiceState;
  runId: string;
  conversationId?: string;
  requestSignal: AbortSignal | null;
  finishRun: (requestSettlementError?: unknown) => boolean;
  normalizeHistory: (
    visibleText: string,
    allowMissingBoundary?: boolean,
  ) => Promise<void>;
}): void {
  const {
    session,
    runId,
    conversationId,
    requestSignal,
    finishRun,
    normalizeHistory,
  } = args;
  setReplyRequestModelErrorHandler(session, async (error, requestState) => {
    // ChatLuna replaces the abort reason with its own ABORTED error, so the run's signal decides.
    const cancellation = error instanceof ReplyRunCancellationError ? error : requestSignal?.reason;
    const expectedCancellation = cancellation instanceof ReplyRunCancellationError && cancellation.runId === runId;
    const userNotice = expectedCancellation ? null : formatReplyModelFailureNotice(error);
    if (!expectedCancellation) {
      const message = error instanceof Error ? error.message : String(error ?? 'unknown error');
      logger.error(
        'reply request_conversation failed before executor cleanup: runId=%s conversationId=%s error=%s',
        runId,
        conversationId ?? '<unknown>',
        message,
      );
      const providerFailure = readReplyProviderHttpFailure(error);
      if (providerFailure) {
        logger.error(
          'reply model upstream failure: runId=%s conversationId=%s chatlunaCode=%s operation=%s httpStatus=%s providerCode=%s providerMessage=%j',
          runId,
          conversationId ?? '<unknown>',
          String(providerFailure.chatlunaCode),
          providerFailure.operation,
          String(providerFailure.httpStatus),
          providerFailure.providerCode ?? '<none>',
          providerFailure.providerMessage ?? '<none>',
        );
      }
      if (error instanceof Error && error.stack) {
        logger.debug(error.stack);
      }
      const terminalFailure = readAgentTerminalContractFailure(error);
      if (terminalFailure) {
        logger.error(
          'reply terminal contract failed: runId=%s conversationId=%s code=%s',
          runId,
          conversationId ?? '<unknown>',
          terminalFailure.code,
        );
      }
    }
    // Model failures have not crossed the OneBot delivery boundary here.
    // Keep the request, but never persist an unconfirmed failure notice as an AI reply.
    const visibleHistoryText = '';
    try {
      await normalizeHistory(
        visibleHistoryText,
        !requestState.requestBoundaryPersisted,
      );
    } catch (cleanupError) {
      logger.warn(
        'reply request failure history cleanup failed: runId=%s conversationId=%s error=%s',
        runId,
        conversationId ?? '<unknown>',
        (cleanupError as Error).message,
      );
      finishRun(cleanupError);
      throw cleanupError;
    }
    finishRun();
    return userNotice ?? undefined;
  });
}

function formatReplyModelFailureNotice(error: unknown): string | null {
  if (readAgentTerminalContractFailure(error)) {
    return '刚才那条没整理好。你再发一次，我重新来。';
  }
  const failure = readReplyProviderHttpFailure(error);
  if (!failure) return null;

  if (failure.httpStatus === 402 && failure.providerCode === 'quota_exceeded') {
    return '主聊天服务请求失败：HTTP 402，error_code=quota_exceeded，当前额度已用完。请等待额度重置、补充额度，或在管理页切换服务。';
  }

  return `主聊天服务请求失败：HTTP ${failure.httpStatus}。请稍后重试；持续失败请联系管理员并提供错误发生时间。`;
}

function readAgentTerminalContractFailure(error: unknown): { code: string } | null {
  const visited = new Set<unknown>();
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current && typeof current === 'object'; depth += 1) {
    if (visited.has(current)) break;
    visited.add(current);
    const record = current as Record<string, unknown>;
    if (record.name === 'AgentTerminalContractError') {
      const code = typeof record.code === 'string' && record.code.trim()
        ? record.code.trim()
        : 'UNKNOWN';
      return { code };
    }
    current = record.originError ?? record.cause;
  }
  return null;
}

function getReplyV2State(session: SessionWithVoiceState): ReplyV2State {
  const current = session.state ?? {};
  const replyV2 = current.qqReplyV2 ?? {};
  current.qqReplyV2 = replyV2;
  session.state = current;
  return replyV2;
}

export function getReplyRouteState(session: SessionWithVoiceState): ReplyRoute | null {
  const route = session.state?.qqReplyV2?.route;
  return route ?? null;
}

export function setReplyRouteState(session: SessionWithVoiceState, route: ReplyRoute): void {
  getReplyV2State(session).route = route;
}
