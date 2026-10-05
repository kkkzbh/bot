import { describe, expect, it, vi } from 'vitest';

// Production loads Koishi through CommonJS; use the same export in this ESM test.
vi.mock('koishi', async () => {
  const { createRequire } = await import('node:module');
  return createRequire(import.meta.url)('koishi');
});
vi.mock('koishi-plugin-chatluna/utils/string', async () => {
  const { createRequire } = await import('node:module');
  return createRequire(import.meta.url)('koishi-plugin-chatluna/utils/string');
});
import { Config as ReplyConfig } from '../../src/plugins/reply/index.js';
import { Config as AttachmentConfig } from '../../src/plugins/attachment/index.js';
import { Config as RealtimeConfig } from '../../src/plugins/realtime-message/index.js';
import { Config as OjConfig } from '../../src/plugins/oj-tools/index.js';

describe('native plugin configuration defaults', () => {
  it('supplies validated defaults and accepts explicit plugin overrides', () => {
    expect(ReplyConfig({})).toMatchObject({ inputMaxSeconds: 60, outputMaxWords: 80, synthTimeoutMs: 300000, replyInterruptCollectWindowMs: 400 });
    expect(ReplyConfig({ outputMaxWords: 96 }).outputMaxWords).toBe(96);
    expect(AttachmentConfig({})).toMatchObject({ maxInjectCount: 5, replayMaxRefs: 5, voiceTranscribeTimeoutMs: 45000 });
    expect(RealtimeConfig({})).toEqual({ tokenBudget: 6000 });
    expect(RealtimeConfig({ tokenBudget: 12000 })).toEqual({ tokenBudget: 12000 });
    expect(OjConfig({})).toEqual({ cacheTtlMs: 300000, requestIntervalMs: 2100, ratingChartWidth: 1789, ratingChartHeight: 838 });
  });

  it('rejects invalid limits at the configuration boundary', () => {
    expect(() => ReplyConfig({ outputMaxWords: 0 })).toThrow();
    expect(() => AttachmentConfig({ replayMaxRefs: -1 })).toThrow();
    expect(() => RealtimeConfig({ tokenBudget: 1.5 })).toThrow();
    expect(() => OjConfig({ requestIntervalMs: 0 })).toThrow();
  });
});
