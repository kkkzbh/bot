import { z } from 'zod';
import { redactAdminLogContent } from '../../shared/log-redaction.js';

export function safeError(error: unknown): string {
  if (error instanceof z.ZodError || error instanceof SyntaxError) return '提交内容格式不正确，请检查后重试。';
  return redactAdminLogContent(error instanceof Error ? error.message : '异环操作失败，请稍后重试。');
}

/** Only named diagnostic fields enter logs or persisted task failures; credentials and causes are excluded. */
export function errorDiagnostic(error: unknown): string {
  const parts = [safeError(error)];
  if (error instanceof Error) for (const key of ['operation', 'phase', 'stage', 'status', 'code', 'providerCode', 'diagnostic'] as const) {
    const value = (error as unknown as Record<string, unknown>)[key];
    if (typeof value === 'string' || typeof value === 'number') parts.push(`${key}=${value}`);
  }
  return redactAdminLogContent(parts.join(' · '));
}
