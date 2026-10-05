import { vi } from 'vitest';
import { encodeChatReplyV1 } from '../../../../../src/plugins/reply/pipeline/chat-reply-v1.js';
import { nativeStructuredReplyContent, type TestStructuredReply } from '../structured-reply-fixture.js';

function createTestWav(durationMs = 100): ArrayBuffer {
  const sampleRate = 8_000;
  const channels = 1;
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const sampleCount = Math.max(1, Math.round((durationMs / 1000) * sampleRate));
  const dataSize = sampleCount * channels * bytesPerSample;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * channels * bytesPerSample, 28);
  buffer.writeUInt16LE(channels * bytesPerSample, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
}

function extractVisibleMessageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((part) => extractVisibleMessageText(part)).join('');
  if (!content || typeof content !== 'object') return String(content ?? '');

  const node = content as {
    type?: string;
    attrs?: { content?: unknown };
    children?: unknown[];
    toString?: () => string;
  };

  if (typeof node.attrs?.content === 'string') {
    return node.attrs.content;
  }

  if (node.type === 'at' && typeof (node as { attrs?: { id?: unknown } }).attrs?.id === 'string') {
    return `@${(node as { attrs?: { id?: string } }).attrs?.id}`;
  }

  if (Array.isArray(node.children) && node.children.length > 0) {
    return node.children.map((child) => extractVisibleMessageText(child)).join('');
  }

  return typeof node.toString === 'function' ? node.toString() : '';
}

function extractSentMessagePayloads(bot: { sendMessage: { mock: { calls: any[][] } } }): string[] {
  return bot.sendMessage.mock.calls.map((call: any[]) => extractVisibleMessageText(call[1]));
}

function createSession(bot: Record<string, any>, overrides: Record<string, unknown> = {}): Record<string, any> {
  const content = overrides.content ?? '';
  return {
    platform: 'onebot',
    channelId: 'group-100',
    guildId: 'group-100',
    userId: 'u1',
    content,
    stripped: { content: String(overrides.strippedContent ?? content) },
    state: {},
    bot,
    send: vi.fn(async () => ['msg-id']),
    ...overrides,
  };
}

function createPluginRoom(conversationId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    conversationId,
    model: 'qqbot-primary/main-chat',
    preset: 'sakiko',
    chatMode: 'plugin',
    ...overrides,
  };
}

function createPluginConversation(conversationId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return createPluginConversationFromRoom(createPluginRoom(conversationId, overrides));
}

function createPluginConversationFromRoom(room: Record<string, unknown>): Record<string, unknown> {
  const conversationId = String(room.conversationId ?? '').trim();
  if (!conversationId) {
    throw new Error('test conversation requires conversationId');
  }
  return {
    conversationId,
    effectiveModel: room.model,
    effectivePreset: room.preset,
    effectiveChatMode: room.chatMode,
    conversation: {
      id: conversationId,
      model: room.model,
      preset: room.preset,
      chatMode: room.chatMode,
    },
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let tick = 0; tick < 20; tick++) await Promise.resolve();
}

function createNativeReplyResponse(
  input: string | Record<string, unknown>,
  capabilities: { canVoice?: boolean; canMeme?: boolean } = {},
) {
  const reply: TestStructuredReply =
    typeof input === 'string'
      ? {
        decision: 'reply',
        outbound_messages: [{ type: 'message', content: input }],
      }
      : input as TestStructuredReply;
  return {
    content: nativeStructuredReplyContent(reply, capabilities),
    additional_kwargs: {},
  };
}

function createChatReplyV1Response(content: string, nonce: string) {
  return {
    content: [
      `CHAT_REPLY_V1 ${nonce}`,
      'DECISION reply',
      'BEGIN message',
      ...content.split('\n').map((line) => `|${line}`),
      'END',
      `DONE ${nonce}`,
    ].join('\n'),
    additional_kwargs: {},
  };
}

/** The final response of a dialogue turn, encoded the way the reply finalizer tool submits it. */
function createDialogueFinalResponse(input: string | TestStructuredReply) {
  const reply = typeof input === 'string'
    ? { decision: 'reply', outbound_messages: [{ type: 'message', content: input }] }
    : input;
  return { content: encodeChatReplyV1(reply as never, 'dialogue0') };
}

function createRawChatReplyV1Response(lines: string[]) {
  return {
    content: lines.join('\n'),
    additional_kwargs: {},
  };
}

function createRawReplyResponse(
  content: unknown,
  providerDiagnostic: Record<string, unknown> | null = null,
) {
  return {
    content,
    additional_kwargs:
      providerDiagnostic == null
        ? {}
        : {
          __chatluna_provider_response_diagnostic_v1: providerDiagnostic,
        },
  };
}

type TestReplyProtocol = 'native_chat_json_schema' | 'native_responses_json_schema' | 'chat_reply_v1';

function createExecutorInputMessage(
  content: unknown = '普通聊聊',
  protocol: TestReplyProtocol = 'native_chat_json_schema',
) {
  return {
    content,
    additional_kwargs: {
      qqbot_final_response_contract: { protocol },
    },
  };
}

function withExecutorInputContract<T extends { additional_kwargs?: Record<string, unknown> }>(
  inputMessage: T,
  protocol: TestReplyProtocol = 'native_chat_json_schema',
): T & { additional_kwargs: Record<string, unknown> } {
  return {
    ...inputMessage,
    additional_kwargs: {
      ...(inputMessage.additional_kwargs ?? {}),
      qqbot_final_response_contract: { protocol },
    },
  };
}

function createStickerState(availableCount = 1) {
  const entry = {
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
    buffer: Buffer.from('fake-sticker'),
  };

  return {
    catalog: {
      version: 1,
      generatedAt: '2026-03-23T00:00:00.000Z',
      model: 'test-model',
      entries: [entry],
      byId: new Map([[entry.id, entry]]),
    },
    preset: 'sakiko',
    availableCount,
  };
}

export { createChatReplyV1Response, createDialogueFinalResponse, createExecutorInputMessage, createPluginConversation, createPluginConversationFromRoom, createPluginRoom, createRawChatReplyV1Response, createRawReplyResponse, createNativeReplyResponse, createSession, createStickerState, createTestWav, extractSentMessagePayloads, extractVisibleMessageText, flushMicrotasks, withExecutorInputContract };
