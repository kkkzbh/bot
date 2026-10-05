import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('koishi', () => {
  type MockSchemaNode = {
    default: () => MockSchemaNode;
    description: () => MockSchemaNode;
  };

  const createSchemaNode = (): MockSchemaNode => ({
    default: () => createSchemaNode(),
    description: () => createSchemaNode(),
  });

  class MockLogger {
    info(): void {}
    warn(): void {}
    debug(): void {}
  }

  return {
    Context: class {},
    Logger: MockLogger,
    Schema: {
      object: () => createSchemaNode(),
      string: () => createSchemaNode(),
    },
  };
});

const stickerCoreMocks = vi.hoisted(() => ({
  loadStickerCatalog: vi.fn(),
}));

vi.mock('../../../src/plugins/sticker/selection.js', () => ({
  loadStickerCatalog: stickerCoreMocks.loadStickerCatalog,
}));

import { apply, inject } from '../../../src/plugins/sticker/index.js';

type DialogueContributor = (turn: Record<string, any>) => unknown;

function createHarness() {
  const contributors = new Map<string, DialogueContributor>();
  const qqbotDialogue = {
    register: vi.fn((name: string, contributor: DialogueContributor) => {
      contributors.set(name, contributor);
      return () => contributors.delete(name);
    }),
  };
  const ctx = {
    modelRuntime: {},
    qqbotDialogue,
    provide: vi.fn(),
    set: vi.fn(),
    effect: (execute: () => unknown) => execute(),
    inject: vi.fn((_deps: string[], scope: (ctx: unknown) => void) => scope(ctx)),
  };

  apply(ctx as never, { stickerDir: './data/chathub/stickers' });

  return {
    contribute: (session: Record<string, any>, preset: string) => contributors.get('sticker')?.({
      session,
      conversationId: 'conv-1',
      room: { conversationId: 'conv-1', preset },
      options: {},
    }),
  };
}

function createCatalog() {
  return {
    version: 1,
    generatedAt: '2026-03-16T00:00:00.000Z',
    model: 'doubao-seed-2-0-mini-260215',
    entries: [
      {
        id: 'bored',
        file: 'images/personas/sakiko/bored.png',
        hash: 'hash-1',
        mime: 'image/png',
        scopes: ['persona:sakiko'],
        caption: '无语少女',
        keywords: ['无语'],
        moods: ['无语'],
        scenes: ['吐槽'],
        historyLabel: '无语少女',
        confidence: 0.95,
        buffer: Buffer.from('fake'),
      },
    ],
    byId: new Map(),
  };
}

function createSession(overrides: Record<string, unknown> = {}): Record<string, any> {
  return {
    platform: 'onebot',
    channelId: 'group-100',
    guildId: 'group-100',
    userId: 'u1',
    state: {},
    bot: { selfId: 'bot-1' },
    ...overrides,
  };
}

describe('chatluna sticker plugin', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    stickerCoreMocks.loadStickerCatalog.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('depends only on the unified model runtime; chat turns reach it through the reply plugin', () => {
    expect(inject).toEqual({
      required: ['modelRuntime'],
    });
  });

  it('stores sticker capability state on the session without injecting prompt fragments', async () => {
    const catalog = createCatalog();
    stickerCoreMocks.loadStickerCatalog.mockReturnValue(catalog);
    const session = createSession();

    const fragments = await createHarness().contribute(session, 'sakiko');

    expect(fragments).toBeUndefined();
    expect(session.state.qqSticker).toEqual({
      catalog,
      preset: 'sakiko',
      availableCount: 1,
    });
  });

  it('counts no available sticker when the persona has none in scope', async () => {
    const catalog = createCatalog();
    stickerCoreMocks.loadStickerCatalog.mockReturnValue(catalog);
    const session = createSession();

    await createHarness().contribute(session, 'other');

    expect(session.state.qqSticker).toEqual({
      catalog,
      preset: 'other',
      availableCount: 0,
    });
  });

  it('leaves the bot\'s own messages without sticker state', async () => {
    stickerCoreMocks.loadStickerCatalog.mockReturnValue(createCatalog());
    const session = createSession({ userId: 'bot-1' });

    await createHarness().contribute(session, 'sakiko');

    expect(session.state.qqSticker).toBeUndefined();
  });
});
