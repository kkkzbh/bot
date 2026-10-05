import { z } from 'zod';
import { sanitizeStructuredReplyText } from '../../../shared/outbound/index.js';
import type { ReplyMessagePart } from '../../../shared/outbound/index.js';
import { STRUCTURED_REPLY_JSON_SCHEMA } from '../../../shared/llm/structured-reply-schema.js';
import type { VoiceOutputLanguage } from '../../../shared/voice/language.js';

export const REPLY_ROUTES = [
  'no_reply',
  'agent',
  'automation',
] as const;

export type ReplyRoute = (typeof REPLY_ROUTES)[number];
export type ReplyToolRouteProfile = Extract<ReplyRoute, 'agent'>;
export type PromptAssemblyRouteProfile = ReplyToolRouteProfile | 'automation';

export type TurnInputImageReference = string | {
  url: string;
  detail?: 'auto' | 'low' | 'high';
};

export interface TurnInputImagePart {
  type: 'image_url';
  image_url: TurnInputImageReference;
}

export interface TurnInput {
  text: string;
  imageParts: TurnInputImagePart[];
  hasImageInput: boolean;
  imageCount: number;
  hasVoiceInput: boolean;
  displayName: string;
  userId: string;
  isDirect: boolean;
  messageId?: string | null;
  channelId?: string | null;
  guildId?: string | null;
  conversationId?: string | null;
}

export interface TurnContinuationContext {
  alreadySentText: string;
  pendingUnitTexts: string[];
  supplementalMessages: string[];
  progressVisibleLines: string[];
}

export interface TurnContext {
  input: TurnInput;
  capabilitySnapshot: {
    canMultiline: boolean;
    canMention?: boolean;
    canVoice: boolean;
    voiceOutputLanguage?: VoiceOutputLanguage;
    canSticker: boolean;
    stickerAvailableCount: number;
    stickerIntentHints?: readonly string[];
    imageAssetRefs: readonly string[];
    source: string;
  } | null;
  policySnapshot: {
    route: ReplyRoute;
    toolRouteProfile: ReplyToolRouteProfile | null;
  };
  continuationContext: TurnContinuationContext | null;
}

export type StructuredReplyMessage =
  | {
      type: 'message';
      content: string;
    }
  | {
      type: 'structured_block';
      content: string;
    }
  | {
      type: 'voice';
      content: string;
    }
  | {
      type: 'image';
      assetRef: string;
      alt: string;
    }
  | {
      type: 'meme';
      content: string;
    };

export interface StructuredReply {
  decision: 'reply' | 'no_reply';
  outbound_messages: StructuredReplyMessage[] | null;
}

export type ResolvedAction =
  | {
      kind: 'message';
      parts: ReplyMessagePart[];
    }
  | {
      kind: 'structured_block';
      content: string;
    }
  | {
      kind: 'voice';
      content: string;
    }
  | {
      kind: 'image';
      assetRef: string;
      alt: string;
    }
  | {
      kind: 'sticker';
      intent: string;
    }
  | {
      kind: 'no_reply';
    };

const STRUCTURED_REPLY_MESSAGE_ITEM_SCHEMA = z.object({
  type: z.literal('message'),
  content: z.string().trim().min(1).describe('One line of conversational speech. Each nonempty line is sent as a separate chat message. Use structured_block for multiline content that must stay together, such as search findings, lists, code, or quotations.'),
}).strict();

const STRUCTURED_REPLY_STRUCTURED_BLOCK_ITEM_SCHEMA = z.object({
  type: z.literal('structured_block'),
  content: z.string().trim().min(1).describe('One complete information block for search findings, comparisons, steps, code, or quotations. Preserve useful multiline formatting and sources; include the detail needed for the question. The whole block is delivered together.'),
}).strict();

const STRUCTURED_REPLY_VOICE_ITEM_SCHEMA = z.object({
  type: z.literal('voice'),
  content: z.string().trim().min(1).max(180),
}).strict();

const STRUCTURED_REPLY_IMAGE_ITEM_SCHEMA = z.object({
  type: z.literal('image'),
  assetRef: z.string().trim().min(1),
  alt: z.string().trim().min(1),
}).strict();

const STRUCTURED_REPLY_MEME_ITEM_SCHEMA = z.object({
  type: z.literal('meme'),
  content: z.string().trim().min(1).max(80),
}).strict();

const STRUCTURED_REPLY_OUTBOUND_ITEM_SCHEMA = z.discriminatedUnion('type', [
  STRUCTURED_REPLY_MESSAGE_ITEM_SCHEMA,
  STRUCTURED_REPLY_STRUCTURED_BLOCK_ITEM_SCHEMA,
  STRUCTURED_REPLY_VOICE_ITEM_SCHEMA,
  STRUCTURED_REPLY_IMAGE_ITEM_SCHEMA,
  STRUCTURED_REPLY_MEME_ITEM_SCHEMA,
]);

const NATIVE_STRUCTURED_REPLY_CONTENT_ITEM_SCHEMA = z.discriminatedUnion('type', [
  STRUCTURED_REPLY_MESSAGE_ITEM_SCHEMA,
  STRUCTURED_REPLY_STRUCTURED_BLOCK_ITEM_SCHEMA,
  STRUCTURED_REPLY_IMAGE_ITEM_SCHEMA,
]);

export interface NativeStructuredReplySchemaOptions {
  canVoice?: boolean;
  canMeme?: boolean;
}

type NativeStructuredReplyResult = {
  decision: 'reply';
  messages: Array<z.infer<typeof NATIVE_STRUCTURED_REPLY_CONTENT_ITEM_SCHEMA>>;
  voice_message?: z.infer<typeof STRUCTURED_REPLY_VOICE_ITEM_SCHEMA> | null;
  meme_message?: z.infer<typeof STRUCTURED_REPLY_MEME_ITEM_SCHEMA> | null;
} | {
  decision: 'no_reply';
  messages: null;
  voice_message?: null;
  meme_message?: null;
};

export function buildNativeStructuredReplyEnvelopeSchema(
  options: NativeStructuredReplySchemaOptions = {},
) {
  const canVoice = options.canVoice !== false;
  const canMeme = options.canMeme !== false;
  const noReply = z.object({
    decision: z.literal('no_reply'),
    messages: z.null(),
    ...(canVoice ? { voice_message: z.null() } : {}),
    ...(canMeme ? { meme_message: z.null() } : {}),
  }).strict();
  const replyVariant = (min: number, max: number, voice: boolean, meme: boolean) => z.object({
    decision: z.literal('reply'),
    messages: z.array(NATIVE_STRUCTURED_REPLY_CONTENT_ITEM_SCHEMA).min(min).max(max)
      .describe('Ordered text, structured blocks, and images. Use [] for a reply containing only voice or a sticker.'),
    ...(canVoice ? { voice_message: voice ? STRUCTURED_REPLY_VOICE_ITEM_SCHEMA : z.null() } : {}),
    ...(canMeme ? { meme_message: meme ? STRUCTURED_REPLY_MEME_ITEM_SCHEMA : z.null() } : {}),
  }).strict();
  // Structural variants remain visible when LangChain exports the Agent tool schema.
  const variants = [
    noReply,
    replyVariant(1, 4, false, false),
    ...(canVoice ? [replyVariant(0, 3, true, false)] : []),
    ...(canMeme ? [replyVariant(0, 3, false, true)] : []),
    ...(canVoice && canMeme ? [replyVariant(0, 2, true, true)] : []),
  ] as [z.ZodType<NativeStructuredReplyResult>, z.ZodType<NativeStructuredReplyResult>, ...z.ZodType<NativeStructuredReplyResult>[]];
  return z.object({ result: z.union(variants) }).strict();
}

export const NATIVE_STRUCTURED_REPLY_ENVELOPE_SCHEMA = buildNativeStructuredReplyEnvelopeSchema();

export type NativeStructuredReplyEnvelope = z.infer<typeof NATIVE_STRUCTURED_REPLY_ENVELOPE_SCHEMA>;

export function unwrapNativeStructuredReplyEnvelope(
  envelope: NativeStructuredReplyEnvelope,
): StructuredReply {
  const result = envelope.result;
  if (result.decision === 'no_reply') {
    return {
      decision: 'no_reply',
      outbound_messages: null,
    };
  }

  return {
    decision: 'reply',
    outbound_messages: [
      ...result.messages,
      ...(result.voice_message == null ? [] : [result.voice_message]),
      ...(result.meme_message == null ? [] : [result.meme_message]),
    ],
  };
}

export const STRUCTURED_REPLY_SCHEMA = z.object({
  decision: z.enum(['reply', 'no_reply']),
  outbound_messages: z.array(STRUCTURED_REPLY_OUTBOUND_ITEM_SCHEMA).min(1).max(4).nullable(),
}).strict().superRefine((reply, context) => {
  if (reply.decision === 'reply' && reply.outbound_messages === null) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['outbound_messages'],
      message: 'decision=reply requires outbound messages.',
    });
  }
  if (reply.decision === 'no_reply' && reply.outbound_messages !== null) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['outbound_messages'],
      message: 'decision=no_reply requires null outbound messages.',
    });
  }
  if (reply.outbound_messages) {
    for (const type of ['voice', 'meme'] as const) {
      if (reply.outbound_messages.filter((message) => message.type === type).length > 1) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['outbound_messages'],
          message: `at most one ${type} message is allowed.`,
        });
      }
    }
  }
});

export function normalizeStructuredReply(raw: unknown): StructuredReply | null {
  const parsed = STRUCTURED_REPLY_SCHEMA.safeParse(raw);
  if (!parsed.success) return null;

  if (parsed.data.decision === 'no_reply') {
    return {
      decision: 'no_reply',
      outbound_messages: null,
    };
  }

  const outboundMessages = parsed.data.outbound_messages?.map((message) =>
    message.type === 'message'
      ? {
          type: 'message' as const,
          content: sanitizeStructuredReplyText(message.content, 'message'),
        }
      : message.type === 'structured_block'
        ? {
            type: 'structured_block' as const,
            content: sanitizeStructuredReplyText(message.content, 'structured_block'),
          }
      : message.type === 'voice'
        ? {
            type: 'voice' as const,
            content: sanitizeStructuredReplyText(message.content, 'voice'),
          }
        : message.type === 'image'
          ? {
              type: 'image' as const,
              assetRef: message.assetRef.trim(),
              alt: sanitizeStructuredReplyText(message.alt, 'image_alt'),
            }
          : {
              type: 'meme' as const,
              content: sanitizeStructuredReplyText(message.content, 'meme'),
            },
  ) ?? null;
  if (!outboundMessages || outboundMessages.some((message) => (
    message.type === 'image' ? !message.assetRef || !message.alt : !message.content
  ))) {
    return null;
  }

  return {
    decision: 'reply',
    outbound_messages: outboundMessages,
  };
}

export function classifyReplyRoute(input: TurnInput, routeHint?: ReplyRoute | null): ReplyRoute {
  if (!input.text.trim() && !input.hasImageInput) return 'no_reply';
  if (routeHint === 'automation') return 'automation';
  if (routeHint === 'agent') return 'agent';
  return 'agent';
}

export { STRUCTURED_REPLY_JSON_SCHEMA };
