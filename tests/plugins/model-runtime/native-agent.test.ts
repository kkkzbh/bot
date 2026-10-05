import { createRequire } from 'node:module';
import { expect, it, vi } from 'vitest';
const { Universal } = createRequire(import.meta.url)('koishi');
import { startNativeAgent } from '../../../src/plugins/model-runtime/native-agent.js';

it('starts the official scheduler only after its model and QQ transport are ready', async () => {
  createRequire(import.meta.url)('koishi-plugin-chatluna');
  let modelReady!: () => void;
  let statusChanged!: () => void;
  const service = { currentConfig: { defaultModel: '无', defaultEmbeddings: '无' }, awaitLoadPlatform: vi.fn(() => new Promise<void>(resolve => { modelReady = resolve; })) };
  const dispose = vi.fn(), cancelTimeout = vi.fn();
  const ctx: any = {
    get: () => service, bots: [{ platform: 'onebot', status: Universal.Status.OFFLINE }], plugin: vi.fn(),
    on: vi.fn((_event, callback) => { statusChanged = callback; return dispose; }), setTimeout: vi.fn(() => cancelTimeout),
  };
  const starting = startNativeAgent(ctx, ['provider'], 'provider/model');
  expect(ctx.plugin).not.toHaveBeenCalled();
  modelReady();
  await vi.waitFor(() => expect(ctx.on).toHaveBeenCalled());
  expect(ctx.plugin).not.toHaveBeenCalled();
  ctx.bots[0].status = Universal.Status.ONLINE;
  statusChanged();
  await starting;
  expect(ctx.plugin).toHaveBeenCalledTimes(1);
  expect(service.currentConfig.defaultModel).toBe('provider/model');
  expect(dispose).toHaveBeenCalled();
  expect(cancelTimeout).toHaveBeenCalled();
});

it('starts without waiting when no QQ transport is configured', async () => {
  createRequire(import.meta.url)('koishi-plugin-chatluna');
  const service = { currentConfig: { defaultModel: '无', defaultEmbeddings: '无' }, awaitLoadPlatform: vi.fn(async () => {}) };
  const ctx: any = { get: () => service, bots: [], plugin: vi.fn(), on: vi.fn(), setTimeout: vi.fn() };
  await startNativeAgent(ctx, ['provider'], 'provider/model');
  expect(ctx.plugin).toHaveBeenCalledTimes(1);
  expect(ctx.on).not.toHaveBeenCalled();
});

it('does not start scheduled execution when model initialization fails', async () => {
  const ctx: any = { get: () => ({ awaitLoadPlatform: async () => { throw new Error('model unavailable'); } }), plugin: vi.fn() };
  await expect(startNativeAgent(ctx, ['provider'], 'provider/model')).rejects.toThrow('model unavailable');
  expect(ctx.plugin).not.toHaveBeenCalled();
});
