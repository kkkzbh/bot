import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createChatChainHarness, type ChatChainPlugin } from './fixtures/chat-chain.js';

const ALL_PLUGINS: ChatChainPlugin[] = [
  'reply', 'model-guard', 'sticker', 'attachment', 'memory', 'native-feature-chat', 'group-natural',
];

/** Each middleware must finish before the next one starts; ChatLuna runs one level concurrently. */
const TURN_SEQUENCE = [
  'resolve_conversation',
  'chatluna_model_guard',
  'resolve_model',
  'qqbot_reply_runtime_prepare',
  'qqbot_turn_context',
  'qqbot_reply_transport_policy',
  'qqbot_reply_prompt_compiler',
  'qqbot_reply_request_guard',
  'qqbot_reply_history_compression',
  'lifecycle-handle_command',
  'request_conversation',
  'qqbot_reply_plan_executor',
  'censor',
];

function levelOf(levels: string[][], name: string): number {
  const index = levels.findIndex((level) => level.includes(name));
  if (index < 0) throw new Error(`${name} is not on the chat chain.`);
  return index;
}

describe('qqbot middlewares on the ChatLuna chat chain', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('runs the reply turn in dependency order around the native request', async () => {
    const levels = (await createChatChainHarness(ALL_PLUGINS)).levels();

    for (const [earlier, later] of TURN_SEQUENCE.slice(1).map((name, index) => [TURN_SEQUENCE[index], name])) {
      expect(levelOf(levels, earlier), `${earlier} before ${later}`).toBeLessThan(levelOf(levels, later));
    }
    expect(levelOf(levels, 'transform_chat_message')).toBeLessThan(levelOf(levels, 'qqbot_reply_runtime_prepare'));
    expect(levelOf(levels, 'group-natural-trigger')).toBeLessThan(levelOf(levels, 'allow_reply'));
  });

  it('leaves the chat chain to the reply turn; features contribute through the reply plugin', async () => {
    const levels = (await createChatChainHarness(ALL_PLUGINS)).levels();
    const ours = levels.flat().filter((name) => name.startsWith('qqbot_') || name === 'chatluna_model_guard');
    expect(ours.sort()).toEqual([
      'chatluna_model_guard',
      'qqbot_reply_history_compression',
      'qqbot_reply_plan_executor',
      'qqbot_reply_prompt_compiler',
      'qqbot_reply_request_guard',
      'qqbot_reply_runtime_prepare',
      'qqbot_reply_transport_policy',
      'qqbot_turn_context',
    ]);
  });

  it.each(['sticker', 'attachment', 'memory', 'native-feature-chat'] as const)('keeps the chain buildable when %s is disabled', async (disabled) => {
    const harness = await createChatChainHarness(ALL_PLUGINS.filter((plugin) => plugin !== disabled));
    expect(() => harness.levels()).not.toThrow();
  });

  // Known defect: reply orders itself against model-guard's middleware names without injecting it.
  it.fails.each(['model-guard'] as const)('keeps the chain buildable when %s is disabled', async (disabled) => {
    const harness = await createChatChainHarness(ALL_PLUGINS.filter((plugin) => plugin !== disabled));
    expect(() => harness.levels()).not.toThrow();
  });
});
