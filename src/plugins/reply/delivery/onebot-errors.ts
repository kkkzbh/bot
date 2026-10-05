import type { VoiceOutputFailure } from '../types.js';

const ONEBOT_CONTENT_BLOCKED_RETCODE = 1200;
export function isOneBotContentBlockedError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;

  const code = Number((error as { code?: unknown }).code);
  if (Number.isFinite(code) && code === ONEBOT_CONTENT_BLOCKED_RETCODE) {
    return true;
  }

  const message = error instanceof Error ? error.message : String(error);
  return /\bretcode:\s*1200\b/.test(message);
}

export function isOneBotRpcTransportUnavailableError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /\b_request is not a function\b/i.test(message);
}

function readOneBotActionRetcode(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null;
  const record = error as Record<string, unknown>;
  const message = error instanceof Error ? error.message : String(error);
  const messageRetcode = /\bretcode:\s*(-?\d+)\b/i.exec(message)?.[1];
  const candidate = record.retcode ?? messageRetcode ?? (
    typeof record.code === 'number' ? record.code : undefined
  );
  const retcode = typeof candidate === 'number' ? candidate : Number(candidate);
  return Number.isSafeInteger(retcode) ? retcode : null;
}

export function isAuthoritativeOneBotActionRejection(error: unknown): boolean {
  const retcode = readOneBotActionRetcode(error);
  return retcode != null && retcode !== 0;
}

export function extractOneBotFailureDetails(error: unknown): Pick<VoiceOutputFailure, 'httpStatus' | 'providerCode'> {
  const record = error && typeof error === 'object' ? error as Record<string, unknown> : {};
  const message = error instanceof Error ? error.message : String(error);
  const messageRetcode = /\bretcode:\s*(-?\d+)\b/i.exec(message)?.[1];
  const rawProviderCode = record.retcode ?? record.code ?? messageRetcode;
  const rawHttpStatus = record.httpStatus ?? record.status;
  const providerCode = (
    (typeof rawProviderCode === 'string' && rawProviderCode.trim())
    || (typeof rawProviderCode === 'number' && Number.isFinite(rawProviderCode) ? String(rawProviderCode) : '')
  );
  const httpStatus = typeof rawHttpStatus === 'number' && Number.isFinite(rawHttpStatus)
    ? rawHttpStatus
    : undefined;
  return {
    ...(providerCode ? { providerCode } : {}),
    ...(httpStatus === undefined ? {} : { httpStatus }),
  };
}
