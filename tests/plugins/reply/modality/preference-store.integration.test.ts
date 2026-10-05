import { afterEach, describe, expect, it as baseIt, vi } from 'vitest';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Context } from 'koishi';

import {
  MODALITY_PREFERENCE_TABLE,
  ModalityPreferenceStore,
  parsePersistentModalityPreference,
  registerModalityPreferenceTable,
  type ModalityPreferenceDatabase,
  type ModalityPreferenceScope,
} from '../../../../src/plugins/reply/modality/preference-store.js';

function scope(overrides: Partial<ModalityPreferenceScope> = {}): ModalityPreferenceScope {
  return {
    platform: 'onebot',
    botSelfId: 'bot-1',
    userId: 'user-1',
    conversationId: 'conversation-1',
    ...overrides,
  };
}

const require = createRequire(import.meta.url);
const { Context: KoishiContext } = require('koishi') as typeof import('koishi');
const sqlite = require('@koishijs/plugin-database-sqlite').default;

afterEach(() => vi.restoreAllMocks());

const it = baseIt.extend<{ database: Context['database'] }>({
  database: async ({}, use) => {
    await mkdir('.runtime/tmp', { recursive: true });
    const directory = await mkdtemp(join(process.cwd(), '.runtime/tmp/modality-preferences-'));
    const ctx = new KoishiContext();
    try {
      ctx.plugin(sqlite, { path: join(directory, 'preferences.db') });
      registerModalityPreferenceTable(ctx.model);
      await ctx.start();
      await ctx.model.prepared();
      await use(ctx.database);
    } finally {
      await ctx.stop();
      await rm(directory, { recursive: true, force: true });
    }
  },
});

describe('modality preference store', () => {
  it('parses only complete future directive clauses', () => {
    const accepted: Array<[string, ReturnType<typeof parsePersistentModalityPreference>]> = [
      ['以后别发语音', { voiceAutomatic: false }],
      ['以后少发点表情包', { stickerAutomatic: false }],
      ['今后可以继续发语音', { voiceAutomatic: true }],
      ['往后表情包可以正常发', { stickerAutomatic: true }],
      ['以后不要再给我发语音和表情包', {
        voiceAutomatic: false,
        stickerAutomatic: false,
      }],
      ['以后可以继续发语音和表情包', {
        voiceAutomatic: true,
        stickerAutomatic: true,
      }],
      ['麻烦以后语音和表情包都别发了！', {
        voiceAutomatic: false,
        stickerAutomatic: false,
      }],
      ['以后别发语音，也可以发表情包', {
        voiceAutomatic: false,
        stickerAutomatic: true,
      }],
    ];
    for (const [text, expected] of accepted) {
      expect(parsePersistentModalityPreference(text), text).toEqual(expected);
    }

    const rejected = [
      '这次别发语音',
      '以后研究一下语音消息怎么发',
      '以后帮我找表情包制作教程',
      '“以后别发语音”这句话是什么意思',
      '以后别发语音这句话是什么意思',
      '我没有说以后别发语音',
      '以后可以继续发语音吗？',
      '以后别发语音，这句话是什么意思',
      '以后别发语音，也可以发语音',
    ];
    for (const text of rejected) {
      expect(parsePersistentModalityPreference(text), text).toEqual({});
    }
  });

  for (const other of [
    { platform: 'other' }, { botSelfId: 'bot-2' },
    { userId: 'user-2' }, { conversationId: 'conversation-2' },
  ]) {
    it(`keeps persisted preferences isolated by ${Object.keys(other)[0]}`, async ({ database }) => {
      const store = new ModalityPreferenceStore(database as ModalityPreferenceDatabase, () => 1_234);

      await expect(store.resolveForTurn(scope(), '以后别发语音')).resolves.toEqual({
        voiceAutomatic: false,
        stickerAutomatic: true,
      });
      await store.resolveForTurn(scope(other), '以后别发表情包');
      const reopened = new ModalityPreferenceStore(database as ModalityPreferenceDatabase);
      await expect(reopened.load(scope())).resolves.toEqual({ voiceAutomatic: false, stickerAutomatic: true });
      await expect(reopened.load(scope(other))).resolves.toEqual({ voiceAutomatic: true, stickerAutomatic: false });
      expect(await database.get(MODALITY_PREFERENCE_TABLE, scope())).toEqual([
        expect.objectContaining({
          ...scope(),
          voiceAutomatic: false,
          stickerAutomatic: true,
          updatedAt: 1_234,
        }),
      ]);
    });
  }

  it('updates coordinated preferences and skips writes without a state change', async ({ database }) => {
    const upsert = vi.spyOn(database, 'upsert');
    const store = new ModalityPreferenceStore(database as ModalityPreferenceDatabase, () => 2_000);

    await expect(store.resolveForTurn(
      scope(),
      '以后不要再给我发语音和表情包',
    )).resolves.toEqual({
      voiceAutomatic: false,
      stickerAutomatic: false,
    });
    expect(upsert).toHaveBeenCalledTimes(1);

    await store.resolveForTurn(scope(), '以后不要发语音和表情包');
    expect(upsert).toHaveBeenCalledTimes(1);

    await expect(store.resolveForTurn(
      scope(),
      '以后可以继续发语音和表情包',
    )).resolves.toEqual({
      voiceAutomatic: true,
      stickerAutomatic: true,
    });
    expect(upsert).toHaveBeenCalledTimes(2);
    expect(await database.get(MODALITY_PREFERENCE_TABLE, {})).toEqual([
      expect.objectContaining({ ...scope(), voiceAutomatic: true, stickerAutomatic: true }),
    ]);
  });

  it('does not persist current-turn, quoted, or denied directives', async ({ database }) => {
    const store = new ModalityPreferenceStore(database as ModalityPreferenceDatabase);

    for (const input of [
      '这次别发表情包',
      '“以后别发语音”这句话是什么意思',
      '我没有说以后别发语音',
    ]) {
      await expect(store.resolveForTurn(scope(), input)).resolves.toEqual({
        voiceAutomatic: true,
        stickerAutomatic: true,
      });
    }
    expect(await database.get(MODALITY_PREFERENCE_TABLE, {})).toEqual([]);
  });
});
