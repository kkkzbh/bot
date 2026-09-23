/** Decode the upstream adapter's error envelope at the product boundary. */
export function readReplyProviderHttpFailure(error: unknown) {
  let current = error;
  const visited = new Set<unknown>();
  while (current instanceof Error && !visited.has(current)) {
    visited.add(current);
    const record = current as Error & { errorCode?: number; originError?: Error; cause?: Error };
    const origin = record.originError;
    const match = origin?.message.match(/^Error when calling (.+?), Status: (\d{3}) .*?, Response: ([\s\S]*)$/);
    if (match) {
      let body: { error?: { code?: unknown; message?: unknown } } = {};
      try { body = JSON.parse(match[3]); } catch { /* Providers may return a non-JSON error body. */ }
      return {
        chatlunaCode: record.errorCode,
        operation: match[1],
        httpStatus: Number(match[2]),
        providerCode: typeof body.error?.code === 'string' ? body.error.code : null,
        providerMessage: typeof body.error?.message === 'string' ? body.error.message : null,
      };
    }
    current = record.originError ?? record.cause;
  }
  return null;
}
