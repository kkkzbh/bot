import { createHash } from 'node:crypto';
import type {
  BaseMessage,
  AIMessage,
  UsageMetadata,
} from '@langchain/core/messages';
import {
  redactContextContent,
  redactContextToolCalls,
  type ModelContextMessage,
  type ModelContextTool,
  type ModelContextPayload,
} from 'koishi-plugin-chatluna/context-trace';
import type { Context } from 'koishi';
import type { TokenLedger } from './store.js';

export async function reportDialogueContext(
  ctx: Context,
  input: {
    requestId: string;
    conversationId: string;
    callId: string;
    callOrdinal: number;
    model: string;
    messages: BaseMessage[];
    tools: ModelContextTool[];
    ledger: TokenLedger;
    contextLimit: number;
    modelContextSize: number;
    toolTokens: number;
    prefixCount: number;
    presetResolution: ModelContextPayload['presetResolution'];
  },
): Promise<void> {
  const messages: ModelContextMessage[] = await Promise.all(
    input.messages.map(async (message, index) => ({
      id: message.id ?? `${input.callId}:${index}`,
      role: message.getType(),
      content: redactContextContent(message.content),
      tokenEstimate: await input.ledger.message(message),
      stage: 'chat_history' as const,
      source: { kind: 'model_input' as const, name: 'dialogue' },
      toolCalls: redactContextToolCalls((message as AIMessage).tool_calls),
      toolCallId:
        'tool_call_id' in message ? String(message.tool_call_id) : undefined,
    })),
  );
  const hash = (value: unknown) =>
    createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const payload: ModelContextPayload = {
    callId: input.callId,
    callOrdinal: input.callOrdinal,
    requestId: input.requestId,
    conversationId: input.conversationId,
    platform: input.model.split('/')[0],
    model: input.model,
    canonicalModel: input.model,
    stream: true,
    presetId: input.presetResolution?.presetId,
    presetResolution: input.presetResolution,
    semanticStage: 'before_provider_serialization',
    contextLimit: input.contextLimit,
    modelContextSize: input.modelContextSize,
    estimatedTokens: messages.reduce(
      (sum, message) => sum + message.tokenEstimate,
      input.toolTokens,
    ),
    assembledCount: messages.length,
    finalCount: messages.length,
    truncated: false,
    assembledMessages: messages,
    finalMessages: messages,
    trace: [],
    tools: input.tools,
    stablePrefixHash: hash([
      input.messages
        .slice(0, input.prefixCount)
        .map((message) => message.content),
      input.tools,
    ]),
    toolsetHash: hash(input.tools),
    createdAt: new Date(),
  };
  await ctx.parallel('chatluna/model-context', payload);
}

export async function reportDialogueUsage(
  ctx: Context,
  input: {
    requestId: string;
    conversationId: string;
    callId: string;
    callOrdinal: number;
    model: string;
    usage: UsageMetadata;
  },
): Promise<void> {
  await ctx.parallel('chatluna/model-usage', {
    source: 'qqbot-dialogue',
    callType: 'llm',
    platform: input.model.split('/')[0],
    model: input.model,
    usageMetadata: input.usage,
    estimated: false,
    success: true,
    createdAt: new Date(),
    context: {
      requestId: input.requestId,
      conversationId: input.conversationId,
      callId: input.callId,
      callOrdinal: input.callOrdinal,
    },
  });
}
