import { describe, expect, it, vi } from 'vitest';
vi.mock('koishi', async () => {
  const { createRequire } = await import('node:module');
  return createRequire(import.meta.url)('koishi');
});
import { Context } from 'koishi';
import * as naturalTrigger from '../../../../src/plugins/triggers/group-natural/index.js';
import { Config } from '../../../../src/plugins/triggers/group-natural/index.js';
import {
  NaturalTriggerConfigService,
} from '../../../../src/plugins/triggers/group-natural/config-service.js';
import {
  naturalTriggerConfigSchema,
  type NaturalTriggerConfig,
} from '../../../../src/plugins/triggers/group-natural/config.js';

function config(): NaturalTriggerConfig {
  return {
    enabled: true,
    allowedGroupIds: ['100'],
    voiceAdmission: { enabled: true },
    mechanisms: {
      quote: { enabled: true },
      alias: { enabled: true, aliases: ['祥子', 'saki'] },
      heuristic: { enabled: true },
      focus: { enabled: true, windowMs: 300_000 },
      activity: { enabled: true, lowerLimit: 0.6, upperLimit: 0.9 },
      random: { enabled: true, probability: 0.25 },
    },
    pacing: {
      minReplyIntervalMs: 2_000,
      debounceMs: 4_000,
      maxDebounceMs: 15_000,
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

describe('natural trigger config domain', () => {
  it('publishes new settings to dependent plugins on native configuration reload', async () => {
    const ctx = new Context();
    ctx.provide('chatluna', {}, true);
    const received: boolean[] = [];
    ctx.plugin({ name: 'trigger-consumer', inject: ['naturalTriggerConfig'], apply(scope) {
      received.push(scope.naturalTriggerConfig.getRuntimeSnapshot().config.enabled);
    } });
    const fork = ctx.plugin(naturalTrigger as never, config())!;
    await ctx.start();
    try {
      await vi.waitFor(() => expect(received).toEqual([true]));
      fork.update({ ...config(), enabled: false });
      await vi.waitFor(() => expect(received).toEqual([true, false]));
      expect(ctx.naturalTriggerConfig.getRuntimeSnapshot().config.enabled).toBe(false);
    } finally { await ctx.stop(); }
  });

  it('rejects duplicate group ids and case-insensitive aliases', () => {
    const duplicateGroups = config();
    duplicateGroups.allowedGroupIds = ['100', '100'];
    expect(naturalTriggerConfigSchema.safeParse(duplicateGroups).success).toBe(false);

    const duplicateAliases = config();
    duplicateAliases.mechanisms.alias.aliases = ['Saki', 'saki'];
    expect(naturalTriggerConfigSchema.safeParse(duplicateAliases).success).toBe(false);
  });

  it('supplies complete, safe native defaults and rejects out-of-range values', () => {
    const defaults = Config({});
    expect(naturalTriggerConfigSchema.safeParse(defaults).success).toBe(true);
    expect(defaults.enabled).toBe(false);
    expect(defaults.allowedGroupIds).toEqual([]);
    expect(() => Config({ allowedGroupIds: ['100 200'] })).toThrow();
    expect(Config({ allowedGroupIds: ['test'] }).allowedGroupIds).toEqual(['test']);
    expect(() => Config({ mechanisms: { random: { probability: 2 } } } as any)).toThrow();
  });

  it('rejects inverted activity limits and a maximum wait shorter than the pause', () => {
    const inverted = config();
    inverted.mechanisms.activity = { enabled: true, lowerLimit: 0.9, upperLimit: 0.6 };
    expect(naturalTriggerConfigSchema.safeParse(inverted).success).toBe(false);

    const shortWait = config();
    shortWait.pacing.maxDebounceMs = 1_000;
    expect(naturalTriggerConfigSchema.safeParse(shortWait).success).toBe(false);
  });

  it('isolates runtime settings from caller mutations and rejects invalid input', () => {
    const input = config();
    const service = new NaturalTriggerConfigService(input);
    input.mechanisms.alias.aliases.push('changed');
    input.allowedGroupIds.push('200');
    const snapshot = service.getRuntimeSnapshot();
    expect(snapshot.config.mechanisms.alias.aliases).toEqual(['祥子', 'saki']);
    expect(snapshot.allowedGroupIds.has('200')).toBe(false);
    expect(() => snapshot.config.allowedGroupIds.push('300')).toThrow();
    expect(() => new NaturalTriggerConfigService({ ...config(), enabled: 'yes' } as any)).toThrow();
  });
});
