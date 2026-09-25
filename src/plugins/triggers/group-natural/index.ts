import { registerChatAdmission } from '../../shared/chat-admission.js';
import { Context, Logger, Schema, Session, type Next } from 'koishi';
import { buildGroupSessionScopeKey, normalizeGroupId } from '../../shared/group-id.js';
import type {
  NaturalTriggerConfig,
  NaturalTriggerConfigService,
} from '../../natural-trigger-config/index.js';
import {
  containsAlias,
  createEmptySpamState,
  recordSpamMessage,
  shouldTriggerByHeuristic,
  type SpamState,
} from './matcher.js';
import {
  activityReachesThreshold,
  createGroupActivity,
  isGroupActivityStale,
  recordBotTurn,
  recordGroupMessage,
  type GroupActivity,
} from './activity.js';
import { CandidateBuffer, ParticipationBudget, type CandidateReason } from './participation.js';
import {
  getNaturalTriggerState,
  setNaturalTriggerState,
  type NaturalTriggerReason,
  type NaturalTriggerState,
} from './state.js';

const logger = new Logger('group-natural-trigger');
const allowReplyResolverName = 'group-natural-trigger';
const STATE_CLEANUP_INTERVAL_MS = 60_000;

export const name = 'group-natural-trigger';
export const inject = {
  required: ['chatluna', 'naturalTriggerConfig'],
} as const;
export const Config = Schema.object({});

export {
  getNaturalTriggerState,
  setNaturalTriggerState,
  type NaturalTriggerReason,
  type NaturalTriggerState,
} from './state.js';

type NaturalTriggerContext = Context & {
  naturalTriggerConfig?: NaturalTriggerConfigService;
  chatluna?: {
    registerAllowReplyResolver?: (
      name: string,
      resolver: (arg: { session: Session; context: unknown }) => boolean | void | Promise<boolean | void>,
    ) => () => void;
  };
};

export class GroupReplyScheduler {
  private readonly nextReplyAt = new Map<string, number>();
  private readonly tails = new Map<string, Promise<void>>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly wait: (ms: number) => Promise<void> = sleep,
  ) {}

  async reserve(groupScopeKey: string, intervalMs: number): Promise<number> {
    const previous = this.tails.get(groupScopeKey) ?? Promise.resolve();
    const reservation = previous.then(async () => {
      const delay = Math.max(0, (this.nextReplyAt.get(groupScopeKey) ?? 0) - this.now());
      if (delay > 0) await this.wait(delay);
      const handlingAt = this.now();
      this.nextReplyAt.set(groupScopeKey, handlingAt + intervalMs);
    });
    this.tails.set(groupScopeKey, reservation);
    try {
      await reservation;
      return this.nextReplyAt.get(groupScopeKey)! - intervalMs;
    } finally {
      if (this.tails.get(groupScopeKey) === reservation) {
        this.tails.delete(groupScopeKey);
      }
    }
  }

  cleanup(now = this.now()): void {
    for (const [key, expiresAt] of this.nextReplyAt) {
      if (expiresAt <= now && !this.tails.has(key)) this.nextReplyAt.delete(key);
    }
  }

  get stateSize(): number {
    return this.nextReplyAt.size + this.tails.size;
  }
}

function normalizeMessageContent(session: Session): string {
  const stripped = session.stripped?.content?.trim();
  if (stripped) return stripped;
  return session.content?.trim() ?? '';
}

function hasImageInput(session: Session): boolean {
  const elements = Array.isArray(session.elements) ? session.elements : [];
  if (elements.some((element) => {
    const type = typeof element?.type === 'string' ? element.type.toLowerCase() : '';
    return type === 'img' || type === 'image';
  })) {
    return true;
  }
  const rawContent = String(session.content ?? '');
  return /<img\b/i.test(rawContent) || /\[CQ:image,[^\]]+\]/i.test(rawContent);
}

function isQuotedToBot(session: Session): boolean {
  const quote = session.quote as { user?: { id?: string } } | undefined;
  return Boolean(quote?.user?.id && quote.user.id === session.bot?.selfId);
}

function isAddressedToBot(session: Session): boolean {
  return Boolean((session.stripped as { atSelf?: boolean } | undefined)?.atSelf);
}

/** A leading mention or a quote of another member means the message is for them. */
function isAddressedToOther(session: Session): boolean {
  const stripped = session.stripped as { atSelf?: boolean; hasAt?: boolean } | undefined;
  const quotedUserId = (session.quote as { user?: { id?: string } } | undefined)?.user?.id;
  return Boolean((stripped?.hasAt && !stripped.atSelf) || (quotedUserId && quotedUserId !== session.bot?.selfId));
}

function resolveGroupId(session: Session): string | null {
  return normalizeGroupId(session.guildId) ?? normalizeGroupId(session.channelId);
}

export function naturalTriggerAllowsGroup(
  session: Pick<Session, 'isDirect' | 'guildId' | 'channelId'>,
  config: NaturalTriggerConfig,
): boolean {
  if (!config.enabled || session.isDirect) return false;
  const groupId = normalizeGroupId(session.guildId) ?? normalizeGroupId(session.channelId);
  return Boolean(groupId && config.allowedGroupIds.includes(groupId));
}

function buildSpamKey(groupScopeKey: string, session: Session): string {
  return `${groupScopeKey}:user:${session.userId ?? ''}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function apply(ctx: Context): void {
  const serviceCtx = ctx as NaturalTriggerContext;
  const configService = serviceCtx.naturalTriggerConfig;
  if (!configService) throw new Error('group-natural-trigger requires naturalTriggerConfig service.');
  const config = configService.getRuntimeSnapshot().config;
  const { mechanisms, pacing } = config;
  const focus = new Map<string, Map<string, number>>();
  const activities = new Map<string, GroupActivity>();
  const spamStates = new Map<string, SpamState>();
  const scheduler = new GroupReplyScheduler();
  const candidates = new CandidateBuffer(pacing);
  const budget = new ParticipationBudget(pacing);
  registerChatAdmission(ctx, allowReplyResolverName, session => Boolean(getNaturalTriggerState(session as unknown as Record<string, unknown>)));

  const activityOf = (groupScopeKey: string) => {
    let activity = activities.get(groupScopeKey);
    if (!activity) activities.set(groupScopeKey, activity = createGroupActivity(mechanisms.activity));
    return activity;
  };
  const inFocus = (groupScopeKey: string, userId: string, now: number) =>
    (focus.get(groupScopeKey)?.get(userId) ?? 0) > now;
  const noteBotTurn = (groupScopeKey: string, userId: string, at: number) => {
    recordBotTurn(activityOf(groupScopeKey), mechanisms.activity, at);
    if (!mechanisms.focus.enabled) return;
    let users = focus.get(groupScopeKey);
    if (!users) focus.set(groupScopeKey, users = new Map());
    users.set(userId, at + mechanisms.focus.windowMs);
  };

  function detectCandidate(
    session: Session,
    groupScopeKey: string,
    content: string,
    now: number,
  ): CandidateReason | null {
    const forOther = isAddressedToOther(session);
    if (mechanisms.focus.enabled && !forOther && inFocus(groupScopeKey, session.userId!, now)) return 'focus';
    if (mechanisms.heuristic.enabled && !forOther && content && shouldTriggerByHeuristic(content)) return 'rule';
    if (forOther) return null;
    if (mechanisms.activity.enabled && activityReachesThreshold(activityOf(groupScopeKey))) return 'activity';
    if (mechanisms.random.enabled && Math.random() < mechanisms.random.probability) return 'random';
    return null;
  }

  async function dispatch(
    session: Session,
    groupScopeKey: string,
    reason: NaturalTriggerReason,
    explicit: boolean,
    next: Next,
  ): Promise<Awaited<ReturnType<Next>>> {
    const handlingAt = await scheduler.reserve(groupScopeKey, pacing.minReplyIntervalMs);
    const end = budget.begin(groupScopeKey, explicit, handlingAt);
    noteBotTurn(groupScopeKey, session.userId!, handlingAt);
    const naturalTrigger: NaturalTriggerState = { reason, explicit };
    try {
      setNaturalTriggerState(session as unknown as Record<string, unknown>, naturalTrigger);
      logger.info(
        'natural trigger decision hit: channel=%s user=%s reason=%s explicit=%s',
        session.channelId,
        session.userId,
        reason,
        String(explicit),
      );
      return await next();
    } finally {
      end();
      setNaturalTriggerState(session as unknown as Record<string, unknown>, null);
    }
  }

  ctx.middleware(async (session, next) => {
    if (!session.userId || session.userId === session.bot?.selfId) return next();
    if (!naturalTriggerAllowsGroup(session, config)) return next();
    const content = normalizeMessageContent(session);
    const imageInput = hasImageInput(session);
    if (!content && !imageInput) return next();
    const groupScopeKey = buildGroupSessionScopeKey(session);
    if (!groupScopeKey) return next();
    const now = Date.now();

    if (config.antiSpam.enabled) {
      const spamKey = buildSpamKey(groupScopeKey, session);
      const spamResult = recordSpamMessage(
        spamStates.get(spamKey) ?? createEmptySpamState(),
        now,
        {
          windowMs: config.antiSpam.windowMs,
          threshold: config.antiSpam.threshold,
          muteMs: config.antiSpam.muteMs,
        },
      );
      spamStates.set(spamKey, spamResult.state);
      if (spamResult.muted) {
        if (spamResult.justMuted) {
          logger.info(
            'mute natural trigger for spam user: channel=%s user=%s durationMs=%d',
            session.channelId,
            session.userId,
            config.antiSpam.muteMs,
          );
        }
        return next();
      }
    }
    recordGroupMessage(activityOf(groupScopeKey), mechanisms.activity, now);

    // ChatLuna answers @-mentions itself; only track the engagement here.
    if (isAddressedToBot(session)) {
      candidates.cancel(groupScopeKey);
      noteBotTurn(groupScopeKey, session.userId, now);
      budget.begin(groupScopeKey, true, now)();
      return next();
    }
    if (mechanisms.quote.enabled && isQuotedToBot(session)) {
      candidates.cancel(groupScopeKey);
      return dispatch(session, groupScopeKey, 'quote', true, next);
    }
    if (content && mechanisms.alias.enabled && containsAlias(content, mechanisms.alias.aliases)) {
      candidates.cancel(groupScopeKey);
      return dispatch(session, groupScopeKey, 'alias', true, next);
    }

    const reason = await candidates.offer(groupScopeKey, detectCandidate(session, groupScopeKey, content, now));
    if (!reason) return next();
    const rejection = budget.check(groupScopeKey, reason, Date.now());
    if (rejection) {
      logger.debug(
        'natural trigger candidate skipped: channel=%s user=%s reason=%s rejection=%s',
        session.channelId,
        session.userId,
        reason,
        rejection,
      );
      return next();
    }
    return dispatch(session, groupScopeKey, reason, false, next);
  });

  ctx.setInterval(() => {
    const now = Date.now();
    for (const [key, users] of focus) {
      for (const [userId, expiresAt] of users) if (expiresAt <= now) users.delete(userId);
      if (!users.size) focus.delete(key);
    }
    for (const [key, activity] of activities) {
      if (isGroupActivityStale(activity, now)) activities.delete(key);
    }
    for (const [key, state] of spamStates) {
      const latest = state.timestamps.at(-1) ?? 0;
      if (state.mutedUntil <= now && latest + config.antiSpam.windowMs <= now) {
        spamStates.delete(key);
      }
    }
    budget.cleanup(now);
    scheduler.cleanup(now);
  }, STATE_CLEANUP_INTERVAL_MS);

  ctx.on('dispose', () => candidates.clear());

  ctx.on('ready', () => {
    logger.info(
      'group natural trigger loaded: groups=%d aliases=%d',
      config.allowedGroupIds.length,
      mechanisms.alias.aliases.length,
    );
  });
}
