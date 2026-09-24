const RATE_LIMIT_PATTERN = /频繁/;
const MAX_SYNC_BACKOFF_MS = 4 * 60 * 60_000;

/** Owners that Chaoxing rate-limited sit out a doubling number of sync rounds. */
export function createDeadlineSyncBackoff(intervalMs: number, now: () => number = Date.now) {
  const owners = new Map<string, { until: number; delayMs: number }>();
  return {
    ready: (ownerKey: string) => (owners.get(ownerKey)?.until ?? 0) <= now(),
    succeeded: (ownerKey: string) => { owners.delete(ownerKey); },
    /** Returns the new delay for a rate limit, or null when the failure is not one. */
    failed(ownerKey: string, reason: string): number | null {
      if (!RATE_LIMIT_PATTERN.test(reason)) return null;
      const delayMs = Math.min(MAX_SYNC_BACKOFF_MS, (owners.get(ownerKey)?.delayMs ?? intervalMs) * 2);
      owners.set(ownerKey, { until: now() + delayMs, delayMs });
      return delayMs;
    },
  };
}
export type DeadlineSyncBackoff = ReturnType<typeof createDeadlineSyncBackoff>;
