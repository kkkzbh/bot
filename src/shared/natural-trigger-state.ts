/**
 * How the natural trigger admitted a group message, carried on the session for reply's prompt.
 * Candidate reasons let the bot join without being named, strongest first.
 */
export const CANDIDATE_REASONS = ['focus', 'rule', 'activity', 'random'] as const;
export type CandidateReason = typeof CANDIDATE_REASONS[number];

export type NaturalTriggerReason = 'alias' | 'quote' | CandidateReason;

export interface NaturalTriggerState {
  reason: NaturalTriggerReason;
  explicit: boolean;
}

type SessionLike = Record<string, unknown> & {
  qqNaturalTrigger?: NaturalTriggerState;
};

export function setNaturalTriggerState(session: SessionLike, state: NaturalTriggerState | null): void {
  if (state) {
    session.qqNaturalTrigger = state;
    return;
  }

  delete session.qqNaturalTrigger;
}

export function getNaturalTriggerState(session: SessionLike): NaturalTriggerState | null {
  return session.qqNaturalTrigger ?? null;
}
