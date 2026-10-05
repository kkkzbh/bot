import { randomUUID } from 'node:crypto';
import type { ModelContextMessage } from '../../shared/presets/trace.js';
import { serializeQqbotHumanMessageContent } from '../../shared/speaker-format.js';
import { gzipSync } from 'node:zlib';
import { DynamicStructuredTool } from '@langchain/core/tools';
import type { UsageMetadata } from '@langchain/core/messages';
import type { Context, Session } from 'koishi';
import type { ChatLunaService } from 'koishi-plugin-chatluna/services/chat';
import { z } from 'zod';
import { createOrderedCallbackManager } from '../../shared/chatluna-callbacks.js';
import { dialogueEvents, dialogueHealth } from '../../shared/dialogue-events.js';
import { requireWorkspaceComputer } from '../../shared/workspace.js';
import { includeAttachmentReferences } from './dialogue/attachment-input.js';
import { registerScheduledContext } from './scheduled-context.js';
import { isReplyChatPlatform } from '../../shared/session/index.js';

type Turn = { session: Session; requestId: string };
type Delivery = {
  say: (turn: Turn, text: string) => Promise<boolean>;
  file: (turn: Turn, file: { url: string; name: string }) => Promise<boolean>;
  observe: (requestId: string, tool: string, output: unknown) => void;
};

export function registerNativeChat(ctx: Context, delivery: Delivery) {
  const service = ctx.get('chatluna') as ChatLunaService;
  const disposers: Array<() => void> = [];
  disposers.push(registerScheduledContext(service));
  const sessions = new Map<string, Session>();
  const failures = new WeakMap<Session, Error>();
  for (const [name, description, createTool] of [
    ['qqbot_say', 'Say a useful complete sentence while work continues.', () => new DynamicStructuredTool({
      name: 'qqbot_say',
      description: 'Deliver a useful interim utterance when work remains. Ordinary complete answers use qqbot_submit_reply. Avoid generic waiting messages.',
      schema: z.object({ text: z.string().trim().min(1).max(2000) }),
      func: async ({ text }, _manager, config) => {
        const turn = config!.configurable!.agentContext;
        if (!await delivery.say({ session: config!.configurable!.session, requestId: turn.requestId }, text)) throw new Error('The reply turn is no longer active.');
        return 'This message was delivered. Continue the task and do not repeat it.';
      },
    })],
    ['qqbot_send_file', 'Send workspace files to this QQ conversation.', () => new DynamicStructuredTool({
      name: 'qqbot_send_file',
      description: 'Upload completed, inspected workspace files to this QQ conversation. Use paths inside the conversation workspace.',
      schema: z.object({ paths: z.array(z.string().min(1)).min(1).max(4) }),
      func: async ({ paths }, _manager, config) => {
        const files = await requireWorkspaceComputer(ctx).publishFile(paths, config as never);
        for (const file of files) {
          config?.signal?.throwIfAborted();
          if (!await delivery.file({ session: config!.configurable!.session, requestId: config!.configurable!.agentContext.requestId }, file)) throw new Error('The reply turn is no longer active.');
        }
        return JSON.stringify({ status: 'confirmed', files: files.map(f => f.name) });
      },
    })],
  ] as const) {
    disposers.push(service.platform.registerTool(name, {
      name, description, selector: () => true,
      authorization: session => session.platform === 'onebot', createTool,
      meta: { source: 'extension', group: 'qqbot', tags: ['qq-delivery'] },
    }));
  }
  disposers.push(service.registerCallbacksProvider(({ session, requestId, conversation, message }) => {
    if (!isReplyChatPlatform(session.platform)) return;
    if (message.additional_kwargs?.qqbot_request_id === requestId) sessions.set(requestId, session);
    const tools = new Map<string, string>();
    const ordinals = new Map<string, number>();
    let ordinal = 0;
    return createOrderedCallbackManager({
      async handleChatModelStart(_llm, batches, callId, _parent, extra) {
        const model = (await service.createChatModel(conversation.model)).value!;
        const messages: ModelContextMessage[] = await Promise.all(batches.flat().map(async message => ({
          id: message.id ?? randomUUID(), role: message.getType(), content: message.content, name: message.name,
          tokenEstimate: await model.getNumTokens(typeof message.content === 'string' ? message.content : JSON.stringify(message.content)),
          stage: 'input' as const, source: { kind: 'model_input' as const, name: 'ChatLuna model callback' },
          ...('tool_calls' in message ? { toolCalls: message.tool_calls as ModelContextMessage['toolCalls'] } : {}),
          ...('tool_call_id' in message ? { toolCallId: String(message.tool_call_id) } : {}),
        })));
        const [platform, ...name] = conversation.model.split('/');
        const rawTools = (extra?.invocation_params as { tools?: Array<{ name?: string; description?: string; schema?: unknown; function?: { name: string; description?: string; parameters?: unknown } }> })?.tools ?? [];
        const callOrdinal = ++ordinal;
        ordinals.set(callId, callOrdinal);
        await ctx.parallel('qqbot/model-context', {
          callId, callOrdinal, requestId, conversationId: conversation.id, platform, model: name.join('/'),
          stream: false, semanticStage: 'before_model_invoke', contextLimit: model.modelInfo.maxTokens,
          modelContextSize: model.modelInfo.maxTokens, estimatedTokens: messages.reduce((total, message) => total + message.tokenEstimate, 0),
          assembledCount: messages.length, finalCount: messages.length, truncated: false,
          assembledMessages: messages, finalMessages: messages, trace: [],
          tools: rawTools.map(tool => ({ name: tool.function?.name ?? tool.name!, description: tool.function?.description ?? tool.description ?? '', schema: tool.function?.parameters ?? tool.schema ?? {} })),
          createdAt: new Date(),
        });
      },
      // Upstream usage events carry no call identity; report usage where the call is known.
      async handleLLMEnd(output, callId) {
        const callOrdinal = ordinals.get(callId);
        ordinals.delete(callId);
        const usage = (output.generations[0]?.[0] as { message?: { usage_metadata?: UsageMetadata } } | undefined)?.message?.usage_metadata;
        if (!callOrdinal || !usage) return;
        const [platform, ...name] = conversation.model.split('/');
        await ctx.parallel('qqbot/model-usage', {
          source: 'qqbot', callType: 'llm', platform, model: name.join('/'), usageMetadata: usage,
          estimated: false, success: true, createdAt: new Date(),
          context: { callId, callOrdinal, requestId, conversationId: conversation.id },
        });
      },
      handleLLMError(_error, callId) { ordinals.delete(callId); },
      handleToolStart(tool, _input, runId) { tools.set(runId, tool.name ?? tool.id.at(-1)!); },
      handleToolEnd(output, runId) { delivery.observe(requestId, tools.get(runId)!, output); tools.delete(runId); },
      handleLLMNewToken(token) {
        dialogueEvents.publish({ requestId, conversationId: conversation.id, itemId: requestId, type: 'text_delta', text: token });
      },
    });
  }));
  disposers.push(ctx.on('chatluna/after-chat', async (_id, source, reply, _variables, _chat, session) => {
    const requestId = source.additional_kwargs.qqbot_request_id;
    if (typeof requestId !== 'string') return;
    sessions.delete(requestId);
    if (typeof reply.content === 'string' && !reply.content.trim()) return;
    const meta = reply.response_metadata.chatluna as { recordId: string };
    if (!meta?.recordId) throw new Error('Native persisted reply is missing its history record ID.');
    reply.additional_kwargs.qqbot_delivery_request = requestId;
    await ctx.database.set('chatluna_message', { id: meta.recordId }, {
      additional_kwargs_binary: Uint8Array.from(gzipSync(JSON.stringify(reply.additional_kwargs))).buffer,
    });
    await (session as any).state?.qqReplyTransport?.handleRequestBoundaryPersisted?.();
  }));
  disposers.push(ctx.on('chatluna/after-chat-error', async (error, _id, _source, _variables, _chat, _chain, requestId) => {
    const session = requestId && sessions.get(requestId);
    if (session) failures.set(session, error);
    if (requestId) sessions.delete(requestId);
  }));
  disposers.push(ctx.middleware(async (session, next) => {
    try { return await next(); }
    finally {
      const error = failures.get(session) ?? (session as any).state?.qqReplyTransport?.nativeContext?.options?.error;
      failures.delete(session);
      const state = (session as any).state?.qqReplyTransport;
      if (error) {
        const notice = await state?.handleRequestModelError?.(error, { requestBoundaryPersisted: false });
        if (notice) await session.send(notice);
      }
      if (state) delete state.nativeContext;
      if (state?.runId) sessions.delete(state.runId);
    }
  }, true));
  dialogueHealth.state = 'ready';
  return () => { disposers.reverse().forEach(dispose => dispose()); dialogueHealth.state = 'stopped'; };
}

export const QQ_HISTORY_COMPRESSION_INSTRUCTION = [
  '这是 QQ 聊天记录。群聊中用户消息以 [speaker_id=… speaker_name="…"] 标明说话人，带 [group_context …] 的是群聊背景消息；AI 消息是 bot 自己的发言。',
  '1. 第一行写：【历史对话摘要：以下是较早聊天的整理，不是任何成员的新发言】',
  '2. 按说话人分段，每段以「名字(speaker_id)：」开头，列出此人的关键陈述、问题或请求、偏好、计划以及与他人的互动。不同人的话不得合并或张冠李戴；无法确定说话人时写明不确定。',
  '3. 尽量原样保留日期时间、数字、链接、文件名、代码或命令、专有名词。',
  '4. 单列「bot 已答复/承诺」：bot 给出的关键回答、答应要做和尚未完成的事项。',
  '5. 单列「未解决」：仍在等待回应的问题及提问人。',
  '6. 记录中已有的旧摘要，把内容并入对应的人名下，不要丢失。',
  '7. 忽略寒暄、表情、刷屏和与后续无关的闲聊。用中文书写。私聊只有一位用户时可不分段，仍须遵守第 3–6 条。',
].join('\n');

/**
 * Run ChatLuna's threshold-gated history compression with the QQ speaker-aware instruction
 * before the native request, so its built-in generic compression finds nothing left to do.
 */
export async function compressNativeHistory(ctx: Context, id: string): Promise<void> {
  const service = ctx.get('chatluna') as ChatLunaService;
  const runtime = service.conversationRuntime;
  // A running request may absorb this message as a pending input; waiting on its lock would defeat that.
  if (runtime.activeByConversation.has(id)) return;
  const conversation = await service.conversation.getConversation(id);
  if (!conversation) return;
  await runtime.compressConversation(conversation, false, QQ_HISTORY_COMPRESSION_INSTRUCTION);
}

/** Prepare product input before entering the native request, so failures propagate. */
export async function prepareNativeInput(ctx: Context, session: Session, id: string, message: import('@langchain/core/messages').BaseMessage, requestId: string) {
  message.additional_kwargs ??= {};
  message.additional_kwargs.qqbot_request_id = requestId;
  includeAttachmentReferences(message);
  message.content = serializeQqbotHumanMessageContent(message.content, message.additional_kwargs);
  if (!ctx.realtimeWindow) return;
  const service = ctx.get('chatluna') as ChatLunaService;
  await service.conversationRuntime.withConversationLock(id, async () => {
    const conversation = await service.conversation.getConversation(id);
    const chat = await service.conversationRuntime.ensureChatInterface(conversation);
    await chat.getChatLunaLLMChainWrapper();
    const model = (await service.createChatModel(conversation.model)).value;
    if (!model) throw new Error('Conversation model is unavailable.');
    await ctx.realtimeWindow!.consume({
      session, budget: 6000,
      count: async message => model.getNumTokens(typeof message.content === 'string' ? message.content : JSON.stringify(message.content)),
      persist: async items => {
        for (const { message } of items) message.content = serializeQqbotHumanMessageContent(message.content, message.additional_kwargs);
        await chat.chatHistory.addMessages(items.map(item => item.message));
      },
    });
  });
}
