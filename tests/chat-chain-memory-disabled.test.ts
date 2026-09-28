import { describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

vi.mock('koishi', () => ({
  Context: class {},
  Logger: class {
    info(): void {}
    warn(): void {}
    error(): void {}
    debug(): void {}
  },
  h: {
    normalize: (value: unknown) => (Array.isArray(value) ? value : [value]),
    text: (content: string) => ({ type: 'text', attrs: { content } }),
    at: (id: string) => ({ type: 'at', attrs: { id } }),
  },
}));

vi.mock('../src/plugins/realtime-message/index.js', () => ({
  discardRealtimeMessageForSession: () => true,
}));

import { apply as applyNativeFeatureChat } from '../src/plugins/native-feature-chat/index.js';

const require = createRequire(__filename);
type Chain = {
  _graph: {
    build: () => Array<Array<{ name: string }>>;
  };
  middleware: (name: string, middleware: () => Promise<number>) => unknown;
};
const { ChatChain } = require('koishi-plugin-chatluna/chains') as {
  ChatChain: new (context: unknown, config: unknown) => Chain;
};

describe('ChatLuna chain without optional memory middleware', () => {
  it('builds and orders the native capability middleware when memory is disabled', async () => {
    const handlers = new Map<string, Array<() => unknown>>();
    const context = {
      effect: (dispose: () => void) => dispose,
      logger: () => ({
        info(): void {},
        warn(): void {},
        error(): void {},
        debug(): void {},
      }),
      on: (event: string, handler: () => unknown) => {
        const list = handlers.get(event) ?? [];
        list.push(handler);
        handlers.set(event, list);
      },
      provide: () => undefined,
      set: () => undefined,
      chatluna: undefined as unknown,
    } as any;
    const chain = new ChatChain(context, {} as any);
    context.chatluna = { chatChain: chain, platform: { registerTool: () => () => {} } };

    chain.middleware('qqbot_turn_context', async () => 2);
    chain.middleware('qqbot_reply_transport_policy', async () => 2);

    applyNativeFeatureChat(context, {});
    for (const handler of handlers.get('ready') ?? []) await handler();

    expect(() => chain._graph.build()).not.toThrow();
    const order = chain._graph.build().flat().map((middleware: { name: string }) => middleware.name);
    expect(order).toEqual([
      'qqbot_turn_context',
      'qqbot_native_feature_capabilities',
      'qqbot_reply_transport_policy',
    ]);
  });
});
