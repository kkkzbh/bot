import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  apply,
  GroupReplyScheduler,
  inject,
} from '../../../../src/plugins/triggers/group-natural/index.js';
import type { NaturalTriggerConfig } from '../../../../src/plugins/triggers/group-natural/index.js';
import type { NaturalTriggerState } from '../../../../src/shared/natural-trigger-state.js';

vi.mock('koishi', () => {
  // Any Schema builder chain evaluates to the same inert node.
  const node: any = new Proxy(function schema() {}, { get: () => node, apply: () => node });
  return {
    Context: class {},
    Logger: class {
      info(): void {}
      debug(): void {}
      warn(): void {}
    },
    Schema: node,
  };
});

type Middleware = (
  session: Record<string, any>,
  next: () => Promise<unknown>,
) => Promise<unknown>;
type AllowReplyResolver = (arg: {
  session: Record<string, any>;
  context: unknown;
}) => unknown;

function defaultConfig(): NaturalTriggerConfig {
  return {
    enabled: true,
    allowedGroupIds: ['100', '200'],
    voiceAdmission: { enabled: true },
    mechanisms: {
      quote: { enabled: true },
      alias: { enabled: true, aliases: ['祥子'] },
      heuristic: { enabled: true },
      focus: { enabled: true, windowMs: 300_000 },
      activity: { enabled: false, lowerLimit: 0.6, upperLimit: 0.9 },
      random: { enabled: false, probability: 0 },
    },
    pacing: {
      minReplyIntervalMs: 0,
      debounceMs: 0,
      maxDebounceMs: 0,
      cooldownMs: 90_000,
      maxPerHour: 12,
    },
    antiSpam: {
      enabled: true,
      windowMs: 10_000,
      threshold: 10,
      muteMs: 180_000,
    },
  };
}

function createHarness(options: {
  mutate?: (config: NaturalTriggerConfig) => void;
} = {}) {
  const config = defaultConfig();
  options.mutate?.(config);
  const middlewares: Middleware[] = [];
  const listeners = new Map<string, Array<(...args: any[]) => unknown>>();
  const disposeResolver = vi.fn();
  const registerAllowReplyResolver = vi.fn(
    (_name: string, _resolver: AllowReplyResolver) => disposeResolver,
  );
  const ctx = {
    middleware: vi.fn((middleware: Middleware) => middlewares.push(middleware)),
    on: vi.fn((name: string, listener: (...args: any[]) => unknown) => {
      listeners.set(name, [...(listeners.get(name) ?? []), listener]);
    }),
    setInterval: vi.fn(),
    chatluna: { registerAllowReplyResolver },
    provide: vi.fn(),
    set(name: string, value: unknown) { (this as Record<string, unknown>)[name] = value; },
  };
  apply(ctx as never, config);
  const runHook = async (name: string): Promise<void> => {
    for (const listener of listeners.get(name) ?? []) await listener();
  };
  return {
    ctx: ctx as typeof ctx & { naturalTriggerConfig: { getRuntimeSnapshot: () => { config: NaturalTriggerConfig } } },
    config,
    middleware: middlewares[0]!,
    registerAllowReplyResolver,
    disposeResolver,
    runReady: () => runHook('ready'),
    runDispose: () => runHook('dispose'),
  };
}

function createSession(overrides: Record<string, unknown> = {}): Record<string, any> {
  const content = String(overrides.content ?? '');
  return {
    platform: 'onebot',
    isDirect: false,
    channelId: '100',
    guildId: '100',
    userId: 'u1',
    content,
    stripped: { content },
    bot: { selfId: 'bot-1' },
    elements: [],
    ...overrides,
  };
}

/** Runs one message under fake timers, flushing a zero-length debounce. */
async function runSettled(
  middleware: Middleware,
  session: Record<string, any>,
): Promise<NaturalTriggerState | null> {
  const result = runAndCapture(middleware, session);
  await vi.advanceTimersByTimeAsync(0);
  return result;
}

async function runAndCapture(
  middleware: Middleware,
  session: Record<string, any>,
): Promise<NaturalTriggerState | null> {
  let naturalTrigger: NaturalTriggerState | null = null;
  await middleware(session, async () => {
    naturalTrigger = session.qqNaturalTrigger ?? null;
  });
  return naturalTrigger;
}

describe('group natural trigger middleware', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('requires ChatLuna and provides its settings to reply as naturalTriggerConfig', () => {
    expect(inject).toEqual({ required: ['chatluna'] });
    const { ctx, config } = createHarness();
    expect(ctx.naturalTriggerConfig.getRuntimeSnapshot().config).toEqual(config);
  });

  it('keeps groups outside the configured scope untouched', async () => {
    const { middleware } = createHarness();
    const state = await runAndCapture(
      middleware,
      createSession({ guildId: '999', channelId: '999', content: '祥子 在吗' }),
    );
    expect(state).toBeNull();
  });

  it('answers quotes and aliases explicitly and treats questions as optional turns', async () => {
    const { middleware } = createHarness();
    await expect(runAndCapture(
      middleware,
      createSession({
        content: '祥子 你能帮我吗',
        quote: { user: { id: 'bot-1' } },
      }),
    )).resolves.toEqual({ reason: 'quote', explicit: true });

    await expect(runAndCapture(
      middleware,
      createSession({ content: '祥子 你能帮我吗', userId: 'u2' }),
    )).resolves.toEqual({ reason: 'alias', explicit: true });

    await expect(runAndCapture(
      middleware,
      createSession({ content: '你能帮我吗', userId: 'u3' }),
    )).resolves.toEqual({ reason: 'rule', explicit: false });
  });

  it('allows quoted image-only messages', async () => {
    const { middleware } = createHarness();
    await expect(runAndCapture(
      middleware,
      createSession({
        content: '',
        stripped: { content: '' },
        elements: [{ type: 'img', attrs: { src: 'https://example.com/1.png' } }],
        quote: { user: { id: 'bot-1' } },
      }),
    )).resolves.toEqual({ reason: 'quote', explicit: true });
  });

  it('honors the quote, alias, heuristic and focus switches independently', async () => {
    const quoteDisabled = createHarness({
      mutate: (config) => {
        config.mechanisms.quote.enabled = false;
        config.mechanisms.heuristic.enabled = false;
        config.mechanisms.focus.enabled = false;
      },
    });
    await expect(runAndCapture(
      quoteDisabled.middleware,
      createSession({
        content: '',
        stripped: { content: '' },
        elements: [{ type: 'img', attrs: { src: 'https://example.com/1.png' } }],
        quote: { user: { id: 'bot-1' } },
      }),
    )).resolves.toBeNull();

    const aliasDisabled = createHarness({
      mutate: (config) => {
        config.mechanisms.alias.enabled = false;
        config.mechanisms.heuristic.enabled = false;
        config.mechanisms.focus.enabled = false;
      },
    });
    await expect(runAndCapture(
      aliasDisabled.middleware,
      createSession({ content: '祥子 在吗' }),
    )).resolves.toBeNull();

    const heuristicDisabled = createHarness({
      mutate: (config) => {
        config.mechanisms.heuristic.enabled = false;
        config.mechanisms.focus.enabled = false;
      },
    });
    await expect(runAndCapture(
      heuristicDisabled.middleware,
      createSession({ content: '你能帮我吗' }),
    )).resolves.toBeNull();

    const focusDisabled = createHarness({
      mutate: (config) => {
        config.mechanisms.focus.enabled = false;
      },
    });
    await runAndCapture(focusDisabled.middleware, createSession({ content: '祥子 在吗' }));
    await expect(runAndCapture(
      focusDisabled.middleware,
      createSession({ content: '继续' }),
    )).resolves.toBeNull();
  });

  it('focuses on the member the bot talked with, within one group', async () => {
    const { middleware } = createHarness();
    await runAndCapture(middleware, createSession({ content: '祥子 在吗' }));
    await expect(runAndCapture(
      middleware,
      createSession({ content: '继续' }),
    )).resolves.toEqual({ reason: 'focus', explicit: false });
    await expect(runAndCapture(
      middleware,
      createSession({ content: '继续', userId: 'u2' }),
    )).resolves.toBeNull();
    await expect(runAndCapture(
      middleware,
      createSession({ guildId: '200', channelId: '200', content: '继续' }),
    )).resolves.toBeNull();
  });

  it('starts focus after a native @-mention without claiming the turn', async () => {
    const { middleware } = createHarness();
    await expect(runAndCapture(
      middleware,
      createSession({ content: '在吗', stripped: { content: '在吗', atSelf: true, hasAt: true, appel: true } }),
    )).resolves.toBeNull();
    await expect(runAndCapture(
      middleware,
      createSession({ content: '继续' }),
    )).resolves.toEqual({ reason: 'focus', explicit: false });
  });

  it('stays out of messages addressed to another member', async () => {
    const { middleware } = createHarness();
    await runAndCapture(middleware, createSession({ content: '祥子 在吗' }));
    await expect(runAndCapture(
      middleware,
      createSession({ content: '你能帮我吗', stripped: { content: '你能帮我吗', hasAt: true } }),
    )).resolves.toBeNull();
    await expect(runAndCapture(
      middleware,
      createSession({ content: '你能帮我吗', quote: { user: { id: 'u9' } } }),
    )).resolves.toBeNull();
  });

  it('holds a burst until the group pauses and answers only its latest message', async () => {
    vi.useFakeTimers();
    const { middleware } = createHarness({
      mutate: (config) => {
        config.pacing.debounceMs = 4_000;
        config.pacing.maxDebounceMs = 15_000;
      },
    });
    const order: string[] = [];
    const states: Array<NaturalTriggerState | null> = [];
    const run = (content: string, userId: string) => {
      const session = createSession({ content, userId });
      return middleware(session, async () => {
        order.push(content);
        states.push(session.qqNaturalTrigger ?? null);
      });
    };
    const runs = [run('你能帮我看看吗', 'u1')];
    await vi.advanceTimersByTimeAsync(1_000);
    runs.push(run('就是这个报错', 'u1'));
    await vi.advanceTimersByTimeAsync(1_000);
    runs.push(run('哈哈', 'u2'));
    await vi.advanceTimersByTimeAsync(3_999);
    expect(order).toEqual(['你能帮我看看吗', '就是这个报错']);
    await vi.advanceTimersByTimeAsync(1);
    await Promise.all(runs);
    expect(order).toEqual(['你能帮我看看吗', '就是这个报错', '哈哈']);
    expect(states).toEqual([null, null, { reason: 'rule', explicit: false }]);
  });

  it('stops waiting at the maximum debounce while the group keeps talking', async () => {
    vi.useFakeTimers();
    const { middleware } = createHarness({
      mutate: (config) => {
        config.pacing.debounceMs = 4_000;
        config.pacing.maxDebounceMs = 6_000;
      },
    });
    const states: Array<NaturalTriggerState | null> = [];
    const run = (content: string) => {
      const session = createSession({ content, userId: 'u2' });
      return middleware(session, async () => { states.push(session.qqNaturalTrigger ?? null); });
    };
    const runs = [run('你能帮我吗')];
    for (let i = 0; i < 2; i += 1) {
      await vi.advanceTimersByTimeAsync(2_500);
      runs.push(run(`补充 ${i}`));
    }
    await vi.advanceTimersByTimeAsync(999);
    expect(states).toEqual([null, null]);
    await vi.advanceTimersByTimeAsync(1);
    await Promise.all(runs);
    expect(states).toEqual([null, null, { reason: 'rule', explicit: false }]);
  });

  it('lets an explicit mention replace a pending candidate', async () => {
    vi.useFakeTimers();
    const { middleware } = createHarness({
      mutate: (config) => {
        config.pacing.debounceMs = 4_000;
        config.pacing.maxDebounceMs = 15_000;
      },
    });
    const pending = runAndCapture(middleware, createSession({ content: '你能帮我吗', userId: 'u2' }));
    const explicit = runAndCapture(middleware, createSession({ content: '祥子 看这里', userId: 'u3' }));
    await expect(pending).resolves.toBeNull();
    await expect(explicit).resolves.toEqual({ reason: 'alias', explicit: true });
  });

  it('cools ambient joins down after the bot speaks but keeps following its partner', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const { middleware } = createHarness({
      mutate: (config) => {
        config.mechanisms.heuristic.enabled = false;
        config.mechanisms.random = { enabled: true, probability: 0.1 };
      },
    });
    await expect(runAndCapture(
      middleware,
      createSession({ content: '普通闲聊', userId: 'u2' }),
    )).resolves.toEqual({ reason: 'random', explicit: false });
    await expect(runAndCapture(
      middleware,
      createSession({ content: '又一句闲聊', userId: 'u3' }),
    )).resolves.toBeNull();
    await expect(runAndCapture(
      middleware,
      createSession({ content: '接着说', userId: 'u2' }),
    )).resolves.toEqual({ reason: 'focus', explicit: false });
  });

  it('caps optional turns per group per hour', async () => {
    vi.useFakeTimers();
    const { middleware } = createHarness({
      mutate: (config) => {
        config.mechanisms.focus.enabled = false;
        config.pacing.maxPerHour = 2;
      },
    });
    const ask = (userId: string) => runSettled(middleware, createSession({ content: '你能帮我吗', userId }));
    await expect(ask('u2')).resolves.toEqual({ reason: 'rule', explicit: false });
    await expect(ask('u3')).resolves.toEqual({ reason: 'rule', explicit: false });
    await expect(ask('u4')).resolves.toBeNull();
    await expect(runSettled(
      middleware,
      createSession({ content: '祥子 在吗', userId: 'u5' }),
    )).resolves.toEqual({ reason: 'alias', explicit: true });
    await vi.advanceTimersByTimeAsync(3_600_000);
    await expect(ask('u6')).resolves.toEqual({ reason: 'rule', explicit: false });
  });

  it('joins a lively group once activity crosses the threshold', async () => {
    vi.useFakeTimers();
    const { middleware } = createHarness({
      mutate: (config) => {
        config.mechanisms.heuristic.enabled = false;
        config.mechanisms.focus.enabled = false;
        config.mechanisms.activity.enabled = true;
      },
    });
    const states: Array<NaturalTriggerState | null> = [];
    for (let i = 0; i < 30; i += 1) {
      states.push(await runSettled(middleware, createSession({ content: `闲聊 ${i}`, userId: `u${i % 4}` })));
      await vi.advanceTimersByTimeAsync(2_000);
    }
    const joined = states.flatMap((state, index) => state ? [index] : []);
    expect(joined.length).toBe(1);
    expect(joined[0]).toBeGreaterThanOrEqual(5);
    expect(states[joined[0]!]).toEqual({ reason: 'activity', explicit: false });
  });

  it('releases held messages on dispose', async () => {
    vi.useFakeTimers();
    const harness = createHarness({
      mutate: (config) => {
        config.pacing.debounceMs = 4_000;
        config.pacing.maxDebounceMs = 15_000;
      },
    });
    const pending = runAndCapture(harness.middleware, createSession({ content: '你能帮我吗' }));
    await harness.runDispose();
    await expect(pending).resolves.toBeNull();
  });

  it('lets spam-suppressed messages continue through later middleware', async () => {
    const { middleware } = createHarness({
      mutate: (config) => {
        config.antiSpam.threshold = 1;
      },
    });
    let nextCalls = 0;
    const session = createSession({ content: '祥子 在吗' });
    await middleware(session, async () => {
      nextCalls += 1;
      expect(session.qqNaturalTrigger).toBeUndefined();
    });
    expect(nextCalls).toBe(1);
  });

  it('bypasses spam accounting when protection is disabled', async () => {
    const { middleware } = createHarness({
      mutate: (config) => {
        config.antiSpam.enabled = false;
        config.antiSpam.threshold = 1;
      },
    });
    await expect(runAndCapture(
      middleware,
      createSession({ content: '祥子 在吗' }),
    )).resolves.toEqual({ reason: 'alias', explicit: true });
  });

  it('serializes concurrent reservations for the same group', async () => {
    let now = 1_000;
    const waits: number[] = [];
    const scheduler = new GroupReplyScheduler(
      () => now,
      async (ms) => {
        waits.push(ms);
        now += ms;
      },
    );
    const [first, second] = await Promise.all([
      scheduler.reserve('onebot:bot:group:100', 2_000),
      scheduler.reserve('onebot:bot:group:100', 2_000),
    ]);
    expect(first).toBe(1_000);
    expect(second).toBe(3_000);
    expect(waits).toEqual([2_000]);
    now = 6_000;
    scheduler.cleanup();
    expect(scheduler.stateSize).toBe(0);
  });
});
