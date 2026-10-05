import { vi } from 'vitest';
import { commandContext, commandHandler } from './koishi-command-fixture.js';
import { createDatabase } from './database-stub.js';

const enabledInGroup100 = (session: { isDirect?: boolean; guildId?: string }) => session.isDirect === true || session.guildId === '100';

export function createCampusModuleHarness() {
  const nativeFeatureChat = {
    registerCapability: vi.fn(() => () => undefined),
    sendReply: vi.fn(async (_session: unknown, _payload: unknown) => undefined),
  };
  const campusAuth = {
    registerProvider: vi.fn(() => () => undefined),
    registerLocationActionProvider: vi.fn(() => () => undefined),
    registerLifecycleListener: vi.fn(() => () => undefined),
    confirmBinding: vi.fn(async () => ({ method: 'managed_credentials' })),
  };
  const ctx = commandContext({
    model: { extend: vi.fn() },
    database: createDatabase(),
    campusAuth,
    nativeFeatureChat,
    puppeteer: {},
  }, enabledInGroup100) as unknown as Record<string, any>;
  return { ctx, campusAuth, nativeFeatureChat, handler: commandHandler(ctx as never) };
}

export function groupSession(content: string, groupId = '100'): Record<string, any> {
  return {
    platform: 'onebot',
    userId: '10001',
    channelId: groupId,
    guildId: groupId,
    isDirect: false,
    content,
    stripped: { content, atSelf: true },
  };
}
