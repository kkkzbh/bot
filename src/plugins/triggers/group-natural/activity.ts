// Group activity scoring adapted from koishi-plugin-chatluna-character.
// A score in [0, 1] rises with sustained and bursty human traffic, and the
// threshold climbs after each bot turn so a lively group is not flooded.

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const WINDOW_SIZE = 90;
const RECENT_WINDOW = 90 * SECOND;
const SHORT_BURST_WINDOW = 30 * SECOND;
const INSTANT_WINDOW = 20 * SECOND;
const MIN_RECENT_MESSAGES = 6;
const MIN_COOLDOWN_TIME = 6 * SECOND;
const COOLDOWN_PENALTY = 0.8;
const THRESHOLD_RESET_TIME = 10 * MINUTE;
const THRESHOLD_STEP_RATIO = 0.1;
const SMOOTHING_WINDOW = 8 * SECOND;
const FRESHNESS_HALF_LIFE = 60 * SECOND;

export interface ActivityLimits {
  lowerLimit: number;
  upperLimit: number;
}

export interface GroupActivity {
  timestamps: number[];
  score: number;
  scoredAt: number;
  threshold: number;
  lastMessageAt: number;
  lastResponseAt: number;
}

export function createGroupActivity(limits: ActivityLimits): GroupActivity {
  return {
    timestamps: [],
    score: 0,
    scoredAt: 0,
    threshold: limits.lowerLimit,
    lastMessageAt: 0,
    lastResponseAt: 0,
  };
}

function logistic(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value > 10) return 0.99995;
  if (value < -10) return 0.00005;
  return 1 / (1 + Math.exp(-value));
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

function smooth(target: number, previous: number, previousAt: number, now: number): number {
  const elapsed = now - previousAt;
  if (previousAt <= 0 || elapsed <= 0) return target;
  return previous + (target - previous) * clamp(1 - Math.exp(-elapsed / SMOOTHING_WINDOW), 0, 1);
}

function rawScore(timestamps: readonly number[], lastResponseAt: number, now: number): number {
  const within = (windowMs: number) => timestamps.filter((at) => now - at <= windowMs);
  const recent = within(RECENT_WINDOW);
  if (recent.length < MIN_RECENT_MESSAGES) return 0;

  const perMinute = (count: number, windowMs: number) => count / windowMs * MINUTE;
  const instant = within(INSTANT_WINDOW);
  const burstRate = perMinute(within(SHORT_BURST_WINDOW).length, SHORT_BURST_WINDOW);
  let score = logistic((perMinute(recent.length, RECENT_WINDOW) - 10) / 3) * 0.65
    + logistic((perMinute(instant.length, INSTANT_WINDOW) - 9) / 2) * 0.35;
  if (burstRate > 12) score += clamp((burstRate - 12) / 4, 0, 1) * 0.25;

  if (instant.length >= 6) {
    const gaps = instant.slice(1).map((at, index) => at - instant[index]!);
    const averageGap = gaps.reduce((total, gap) => total + gap, 0) / gaps.length;
    score *= 0.7 + 0.3 * logistic((12 * SECOND - averageGap) / (6 * SECOND));
  }

  const latest = timestamps.at(-1) ?? now;
  score *= 0.55 + 0.45 * Math.exp(-(now - latest) / FRESHNESS_HALF_LIFE);

  const sinceResponse = now - lastResponseAt;
  if (lastResponseAt > 0 && sinceResponse < MIN_COOLDOWN_TIME) {
    score *= (sinceResponse / MIN_COOLDOWN_TIME) ** 2;
  }
  return clamp(score, 0, 1);
}

/** Records one human message and refreshes the smoothed score. */
export function recordGroupMessage(activity: GroupActivity, limits: ActivityLimits, now: number): void {
  if (activity.lastMessageAt > 0 && now - activity.lastMessageAt >= THRESHOLD_RESET_TIME) {
    activity.threshold = limits.lowerLimit;
  }
  activity.timestamps.push(now);
  if (activity.timestamps.length > WINDOW_SIZE) activity.timestamps.shift();
  activity.lastMessageAt = now;
  activity.score = clamp(
    smooth(rawScore(activity.timestamps, activity.lastResponseAt, now), activity.score, activity.scoredAt, now),
    0,
    1,
  );
  activity.scoredAt = now;
}

export function activityReachesThreshold(activity: GroupActivity): boolean {
  return activity.score >= activity.threshold;
}

/** Applies the post-turn penalty and raises the threshold toward the upper limit. */
export function recordBotTurn(activity: GroupActivity, limits: ActivityLimits, now: number): void {
  activity.score = Math.max(0, activity.score - COOLDOWN_PENALTY);
  activity.scoredAt = now;
  activity.lastResponseAt = now;
  const step = (limits.upperLimit - limits.lowerLimit) * THRESHOLD_STEP_RATIO;
  activity.threshold = clamp(activity.threshold + step, limits.lowerLimit, limits.upperLimit);
}

export function isGroupActivityStale(activity: GroupActivity, now: number): boolean {
  return now - Math.max(activity.lastMessageAt, activity.lastResponseAt) >= THRESHOLD_RESET_TIME;
}
