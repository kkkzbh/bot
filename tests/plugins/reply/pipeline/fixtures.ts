import { vi } from 'vitest';

vi.mock('koishi', async () => (await import('node:module')).createRequire(import.meta.url)('koishi'));

function providerResponse(result: unknown) {
  return { content: JSON.stringify({ result }) };
}

function createTurnInput(text: string) {
  return {
    text,
    imageParts: [],
    hasImageInput: false,
    imageCount: 0,
    hasVoiceInput: false,
    displayName: '小祥',
    userId: 'u1',
    isDirect: true,
    conversationId: 'conv-1',
  };
}

function createGroupTurnInput(text: string) {
  return {
    ...createTurnInput(text),
    isDirect: false,
    channelId: '1019832161',
    guildId: '1019832161',
  };
}

function createGroupSession(
  members: Array<{ user_id: string | number; card?: string; nickname?: string }> = [
    { user_id: 3623807220, card: '刘若希', nickname: '希娃儿' },
  ],
) {
  return {
    isDirect: false,
    channelId: '1019832161',
    guildId: '1019832161',
    bot: {
      selfId: 'bot-1',
      platform: 'onebot',
      internal: {
        getGroupMemberList: vi.fn(async () => members),
      },
    },
  } as never;
}

export { createGroupSession, createGroupTurnInput, createTurnInput, providerResponse };
