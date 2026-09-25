import type { NaturalTriggerConfig } from '../../natural-trigger-config/index.js';

/** Signals that let the bot join without being named, strongest first. */
export const CANDIDATE_REASONS = ['focus', 'rule', 'activity', 'random'] as const;
export type CandidateReason = typeof CANDIDATE_REASONS[number];

const HOUR_MS = 3_600_000;

/** Ambient signals join an unrelated conversation, so they respect the cooldown. */
export function isAmbientReason(reason: CandidateReason): boolean {
  return reason === 'activity' || reason === 'random';
}

function strongest(left: CandidateReason | null | undefined, right: CandidateReason | null | undefined) {
  if (!left) return right ?? null;
  if (!right) return left;
  return CANDIDATE_REASONS.indexOf(left) <= CANDIDATE_REASONS.indexOf(right) ? left : right;
}

interface PendingCandidate {
  reason: CandidateReason;
  firstAt: number;
  timer: ReturnType<typeof setTimeout>;
  settle: (reason: CandidateReason | null) => void;
}

/**
 * Holds the latest message of a group until the conversation pauses, so one
 * burst costs at most one model turn. Each new message takes over the hold and
 * releases the previous one, which keeps downstream middleware in arrival order.
 */
export class CandidateBuffer {
  private readonly pending = new Map<string, PendingCandidate>();

  constructor(
    private readonly timing: Pick<NaturalTriggerConfig['pacing'], 'debounceMs' | 'maxDebounceMs'>,
    private readonly now: () => number = Date.now,
  ) {}

  /** Resolves with the carried reason once the group is quiet, or null when superseded. */
  offer(groupScopeKey: string, reason: CandidateReason | null): Promise<CandidateReason | null> {
    const previous = this.release(groupScopeKey);
    const carried = strongest(previous?.reason, reason);
    if (!carried) return Promise.resolve(null);
    const now = this.now();
    const firstAt = previous?.firstAt ?? now;
    const { debounceMs, maxDebounceMs } = this.timing;
    const delay = Math.max(0, Math.min(debounceMs, firstAt + maxDebounceMs - now));
    return new Promise((resolve) => {
      const entry: PendingCandidate = {
        reason: carried,
        firstAt,
        settle: resolve,
        timer: setTimeout(() => {
          if (this.pending.get(groupScopeKey) !== entry) return;
          this.pending.delete(groupScopeKey);
          resolve(carried);
        }, delay),
      };
      this.pending.set(groupScopeKey, entry);
    });
  }

  cancel(groupScopeKey: string): void {
    this.release(groupScopeKey);
  }

  clear(): void {
    for (const key of [...this.pending.keys()]) this.release(key);
  }

  get size(): number {
    return this.pending.size;
  }

  private release(groupScopeKey: string): PendingCandidate | undefined {
    const entry = this.pending.get(groupScopeKey);
    if (!entry) return undefined;
    clearTimeout(entry.timer);
    this.pending.delete(groupScopeKey);
    entry.settle(null);
    return entry;
  }
}

export type BudgetRejection = 'in_flight' | 'cooldown' | 'hourly_limit';

/** Per-group spending limits for turns the bot starts on its own. */
export class ParticipationBudget {
  private readonly lastTurnAt = new Map<string, number>();
  private readonly implicitTurns = new Map<string, number[]>();
  private readonly inFlight = new Map<string, number>();

  constructor(private readonly pacing: Pick<NaturalTriggerConfig['pacing'], 'cooldownMs' | 'maxPerHour'>) {}

  check(groupScopeKey: string, reason: CandidateReason, now: number): BudgetRejection | null {
    const ambient = isAmbientReason(reason);
    if (ambient && (this.inFlight.get(groupScopeKey) ?? 0) > 0) return 'in_flight';
    const { cooldownMs, maxPerHour } = this.pacing;
    if (ambient && now - (this.lastTurnAt.get(groupScopeKey) ?? -Infinity) < cooldownMs) return 'cooldown';
    if (this.recentImplicitTurns(groupScopeKey, now).length >= maxPerHour) return 'hourly_limit';
    return null;
  }

  /** Records a bot turn; the returned callback ends its in-flight window. */
  begin(groupScopeKey: string, explicit: boolean, now: number): () => void {
    this.lastTurnAt.set(groupScopeKey, now);
    if (!explicit) this.implicitTurns.set(groupScopeKey, [...this.recentImplicitTurns(groupScopeKey, now), now]);
    this.inFlight.set(groupScopeKey, (this.inFlight.get(groupScopeKey) ?? 0) + 1);
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      const remaining = (this.inFlight.get(groupScopeKey) ?? 1) - 1;
      if (remaining > 0) this.inFlight.set(groupScopeKey, remaining);
      else this.inFlight.delete(groupScopeKey);
    };
  }

  cleanup(now: number): void {
    const { cooldownMs } = this.pacing;
    for (const [key, at] of this.lastTurnAt) {
      if (now - at >= Math.max(cooldownMs, HOUR_MS) && !this.inFlight.has(key)) this.lastTurnAt.delete(key);
    }
    for (const key of this.implicitTurns.keys()) {
      if (this.recentImplicitTurns(key, now).length === 0) this.implicitTurns.delete(key);
    }
  }

  private recentImplicitTurns(groupScopeKey: string, now: number): number[] {
    const recent = (this.implicitTurns.get(groupScopeKey) ?? []).filter((at) => now - at < HOUR_MS);
    if (recent.length) this.implicitTurns.set(groupScopeKey, recent);
    return recent;
  }
}
