import { redactAdminLogContent } from '../../shared/log-redaction.js';

/** Persist the typed error chain without copying request headers or credentials. */
export function dialogueFailure(error: unknown) {
  const causes: Array<Record<string, string | number | boolean>> = [];
  const seen = new Set<object>();
  let current: unknown = error;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const value = current as Record<string, unknown>;
    const cause: Record<string, string | number | boolean> = {};
    for (const key of ['name', 'message', 'operation', 'stage', 'status', 'httpStatus', 'providerCode', 'providerMessage', 'errorCode', 'retryable', 'isTimeout']) {
      const field = value[key];
      if (typeof field === 'string') cause[key] = redactAdminLogContent(field);
      else if (typeof field === 'number' || typeof field === 'boolean') cause[key] = field;
    }
    causes.push(cause);
    current = value.originError ?? value.cause;
  }
  return { message: redactAdminLogContent(String(error)), causes };
}
