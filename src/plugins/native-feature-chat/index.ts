import '../shared/chatluna-init.js';
import {
  AIMessage,
  HumanMessage,
} from '@langchain/core/messages';
import { createHash } from 'node:crypto';
import { Context, h, Logger, type Session } from 'koishi';
import type {
  NativeFeatureCapability,
  NativeFeatureChatServiceLike,
  NativeFeatureHistoryResult,
  NativeFeatureReplyInput,
} from '../../types/native-feature-chat.js';
import '../../types/native-feature-chat.js';
import {
  createChatLunaHistoryWriter,
  type ChatLunaHistoryDatabaseLike,
  type ChatLunaHistoryServiceLike,
} from '../shared/chatluna-history.js';
import {
  resolveChatLunaRoomLike,
  type QqbotChatLunaContextOptionsLike,
} from '../shared/chatluna-conversation.js';
import { registerPromptFragment } from '../shared/prompt-context/index.js';
import type { ChatLunaTool } from 'koishi-plugin-chatluna/llm-core/platform/types';
import { createFeatureHelpTool, FeatureHelpRegistry, FEATURE_HELP_DESCRIPTION, FEATURE_HELP_TOOL } from './help.js';
import { resolveSessionDisplayName } from '../shared/session/index.js';
import { discardRealtimeMessageForSession } from '../realtime-message/index.js';

const ChatLunaChains = require('koishi-plugin-chatluna/chains') as {
  ChainMiddlewareRunStatus: { CONTINUE: number };
};

export const name = 'native-feature-chat';
export const inject = { required: ['database', 'chatluna'] } as const;

export interface Config {}

type ChainHookBuilder = {
  after(name: string): ChainHookBuilder;
  before(name: string): ChainHookBuilder;
};

type ActiveConversationResolution = {
  conversationId?: string | null;
  effectiveModel?: string | null;
  conversation?: {
    id?: string | null;
    model?: string | null;
  } | null;
};

type NativeFeatureChatLuna = ChatLunaHistoryServiceLike & {
  conversation?: {
    resolveConversation?: (
      session: Session,
      options: { mode: 'active'; useRoutePresetLane: true },
    ) => Promise<ActiveConversationResolution>;
  };
  platform: { registerTool(name: string, tool: ChatLunaTool): () => void };
  chatChain?: {
    middleware: (
      name: string,
      middleware: (session: unknown, context: unknown) => Promise<number>,
      owner: Context,
    ) => ChainHookBuilder;
  };
};

type NativeFeatureContext = {
  database: ChatLunaHistoryDatabaseLike;
  chatluna: NativeFeatureChatLuna;
};

const logger = new Logger(name);

function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function buildSpeakerTaggedText(session: Session, text: string): string {
  const userId = normalizeText(session.userId);
  if (!userId) {
    throw new Error('native feature history requires session.userId.');
  }
  const speakerName = resolveSessionDisplayName(session);
  return `[speaker_id=${userId} speaker_name=${JSON.stringify(speakerName)}] ${text}`.trim();
}

class NativeFeatureChatService implements NativeFeatureChatServiceLike {
  readonly knowledge = new FeatureHelpRegistry();

  constructor(private readonly ctx: NativeFeatureContext) {}

  isCommandRequest(session: Session): boolean { return this.knowledge.isCommandRequest(session); }

  registerCapability(capability: NativeFeatureCapability): () => void {
    return this.knowledge.register(capability);
  }

  buildCapabilityReference(session: Session): string {
    return [
      '可用 qqbot_feature_help 主动查询本 bot 的功能、准确命令、参数和示例，用于介绍能力和纠正用法。',
      '插件知识查询只读；命令由用户触发。根据当前聊天需要自然回答，避免重复发送已有卡片内容。',
      '历史中标记为功能回复的文字是已发送卡片或消息的模型可读内容，属于聊天记录，不是新的发送请求。',
      ...this.knowledge.turnReferences(session),
    ].join('\n');
  }

  async sendReply(
    session: Session,
    input: NativeFeatureReplyInput,
  ): Promise<NativeFeatureHistoryResult | null> {
    if (![input.featureId, input.commandId, input.userText, input.contextText].every(value => value.trim())) {
      throw new Error('Native feature reply requires feature, command, request and model context.');
    }
    if (!Number.isSafeInteger(input.replyIndex) || input.replyIndex < 0) throw new Error('Native feature reply requires a valid reply index.');
    for (const copy of input.textCopies ?? []) {
      if (!copy.trim() || !input.contextText.includes(copy)) throw new Error('Text copies must already appear in the reply context.');
    }
    const receipts = await session.send(input.reply, input.sendOptions);
    if (!receipts?.length) {
      logger.warn('native feature delivery unconfirmed: feature=%s command=%s messageId=%s', input.featureId, input.commandId, session.messageId);
      throw new Error('QQ 未确认收到命令回复。');
    }
    let history: NativeFeatureHistoryResult | null = null;
    try {
      history = await this.recordExchange(session, input);
    } catch (error) {
      logger.warn(
        'native feature reply history write failed: feature=%s command=%s messageId=%s error=%s',
        input.featureId,
        input.commandId,
        normalizeText(session.messageId) || '<unknown>',
        error instanceof Error ? error.message : String(error),
      );
    }
    for (const copy of input.textCopies ?? []) {
      const copyReceipts = await session.send(h.text(copy), input.sendOptions);
      if (!copyReceipts.length) throw new Error('QQ 未确认收到文本副本。');
    }
    return history;
  }

  async recordExchange(
    session: Session,
    input: NativeFeatureReplyInput,
  ): Promise<NativeFeatureHistoryResult> {
    const featureId = normalizeText(input.featureId);
    const commandId = normalizeText(input.commandId);
    const userText = normalizeText(input.userText);
    const contextText = normalizeText(input.contextText);
    if (!featureId || !commandId || !userText || !contextText) {
      throw new Error('native feature history input is incomplete.');
    }

    const conversationService = this.ctx.chatluna.conversation;
    if (typeof conversationService?.resolveConversation !== 'function') {
      throw new Error('native feature history requires ChatLuna conversation service.');
    }
    const resolved = await conversationService.resolveConversation(session, {
      mode: 'active',
      useRoutePresetLane: true,
    });
    const conversationId = normalizeText(resolved.conversation?.id) || normalizeText(resolved.conversationId);
    if (!conversationId) {
      throw new Error('native feature history could not resolve an active conversation.');
    }

    if (!session.messageId || !session.platform || !session.selfId || !session.channelId) {
      throw new Error('Native feature history requires platform, bot, channel and source message identity.');
    }
    const exchangeId = createHash('sha256').update(JSON.stringify([
      session.platform, session.selfId, session.channelId, session.isDirect === true,
      session.messageId, commandId, input.replyIndex,
    ])).digest('hex');
    const humanRecordId = `native-feature:${featureId}:${exchangeId}:human`;
    const assistantRecordId = `native-feature:${featureId}:${exchangeId}:assistant`;
    const speakerId = normalizeText(session.userId);
    const speakerName = resolveSessionDisplayName(session);
    const triggerMessageId = normalizeText(session.messageId) || null;
    const metadata = {
      version: 'v2',
      replyIndex: input.replyIndex,
      featureId,
      commandId,
      success: input.success,
      triggerMessageId,
    };

    const humanMessage = new HumanMessage({
      content: buildSpeakerTaggedText(session, userText),
      id: speakerId,
      response_metadata: {
        chatluna: { recordId: humanRecordId },
      },
      additional_kwargs: {
        qqbot_speaker_format: {
          version: 'speaker_id_v1',
          speakerId,
          speakerName,
          isDirect: session.isDirect === true,
          preformatted: true,
        },
        qqbot_native_feature: {
          ...metadata,
          role: 'request',
        },
      },
    });

    const assistantMessage = new AIMessage({
      content: `[功能回复 feature=${featureId} command=${commandId} recipient=${speakerId}；以下为已发送内容]\n${contextText}`,
      response_metadata: {
        chatluna: { recordId: assistantRecordId },
      },
      additional_kwargs: {
        qqbot_native_feature: {
          ...metadata,
          role: 'result',
        },
      },
    });

    const writer = await createChatLunaHistoryWriter({
      database: this.ctx.database, logger, conversationId, chatluna: this.ctx.chatluna,
    });
    await writer.addMessages([humanMessage, assistantMessage]);
    discardRealtimeMessageForSession(session);

    return {
      conversationId,
      humanRecordId,
      assistantRecordId,
    };
  }
}

export function apply(ctx: Context, _config: Config = {}): void {
  const serviceCtx = ctx as unknown as NativeFeatureContext;
  const service = new NativeFeatureChatService(serviceCtx);
  ctx.provide('nativeFeatureChat');
  ctx.set('nativeFeatureChat', service);
  const unregisterTool = serviceCtx.chatluna.platform.registerTool(FEATURE_HELP_TOOL, {
    name: FEATURE_HELP_TOOL, description: FEATURE_HELP_DESCRIPTION,
    selector: () => true, authorization: session => Boolean(session.userId),
    createTool: () => createFeatureHelpTool(service.knowledge),
  });
  ctx.on('dispose', unregisterTool);

  let runtimeRegistered = false;
  const ensureRuntimeRegistered = (): boolean => {
    if (runtimeRegistered) return true;
    const chain = serviceCtx.chatluna.chatChain;
    if (!chain) return false;

    chain
      .middleware('qqbot_native_feature_capabilities', async (rawSession, rawContext) => {
        const session = rawSession as Session;
        const context = rawContext as { options?: QqbotChatLunaContextOptionsLike };
        const reference = service.buildCapabilityReference(session);
        const conversationId = resolveChatLunaRoomLike(context.options)?.conversationId;
        if (!reference || !conversationId) {
          return ChatLunaChains.ChainMiddlewareRunStatus.CONTINUE;
        }

        registerPromptFragment(conversationId, {
          source: 'qqbot_native_features',
          title: 'QQ Native Feature Capabilities',
          authority: 'reference',
          trust: 'trusted',
          ttl: 'turn',
          channel: 'nativeCapabilities',
          payload: {
            kind: 'text',
            value: reference,
          },
        });
        return ChatLunaChains.ChainMiddlewareRunStatus.CONTINUE;
      }, ctx)
      .after('qqbot_turn_context')
      .before('qqbot_reply_transport_policy')
      .before('lifecycle-handle_command');

    runtimeRegistered = true;
    logger.info('native feature capability middleware registered.');
    return true;
  };

  ctx.on('ready', () => {
    ensureRuntimeRegistered();
  });
  ctx.on('chatluna/chat-chain-added', () => {
    ensureRuntimeRegistered();
  });
}
