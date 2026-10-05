import { expect, it } from 'vitest';
import { resolveNativeToolMask } from '../../../src/plugins/reply/native-tools.js';

it.each(['agent', 'automation'] as const)('intersects product, native visibility and native call authority for %s', async route => {
  const names = ['allowed', 'product-denied', 'native-hidden', 'authority-denied'];
  const ctx = {
    get: () => ({ platform: { getFilteredTools: (mask: { allow: string[] }) => names.filter(name => mask.allow.includes(name)) } }),
    toolPolicy: { resolveToolMask: async () => ({ allow: ['allowed', 'native-hidden', 'authority-denied'] }) },
    chatluna_agent: { permission: {
      createMainToolMask: () => ({ allow: ['allowed', 'product-denied', 'authority-denied'] }),
      createToolCallMask: async () => ({ allow: ['allowed', 'product-denied'] }),
    } },
  };
  expect(await resolveNativeToolMask(ctx as never, {} as never, route, {})).toEqual({
    mode: 'allow', allow: ['allowed'], deny: [], toolCallMask: { mode: 'allow', allow: ['allowed'], deny: [] },
  });
});
