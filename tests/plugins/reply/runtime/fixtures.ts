import type { TurnInput } from '../../../../src/plugins/reply/pipeline/types.js';

export function createArgs(overrides: Record<string, unknown> = {}) {
  const inputOverrides = (overrides.input ?? {}) as Partial<TurnInput>;
  const { imageParts = [], ...inputRest } = inputOverrides;
  const { input: _input, ...runOverrides } = overrides;
  const input: TurnInput = {
    text: '第一条',
    hasImageInput: false,
    imageCount: 0,
    hasVoiceInput: false,
    displayName: '用户',
    userId: 'u1',
    isDirect: true,
    ...inputRest,
    imageParts,
  };
  return {
    runId: 'run-1',
    queueKey: 'queue:group-1',
    actorKey: 'queue:group-1:user:u1',
    conversationId: 'conv-1',
    room: { conversationId: 'conv-1' },
    input,
    ...runOverrides,
  };
}
