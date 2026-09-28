import 'koishi';
import type { Fragment, Session, Universal } from 'koishi';

export interface NativeFeatureCapability {
  id: string;
  title: string;
  description: string;
  commands: readonly NativeFeatureCommand[];
  availableIn(session: Session): boolean;
  matchesCommand(session: Session): boolean;
  turnReference?(session: Session): string | null;
  buildReference(session: Session): string;
}

export interface NativeFeatureCommand {
  declaration: string;
  description: string;
  aliases: readonly string[];
}

export interface NativeFeatureReply {
  reply: Fragment;
  contextText: string;
  success?: boolean;
  /** Optional separate plain-text copies already present in contextText. */
  textCopies?: readonly string[];
}

export interface NativeFeatureReplyInput extends NativeFeatureReply {
  featureId: string;
  commandId: string;
  userText: string;
  replyIndex: number;
  success: boolean;
  sendOptions?: Universal.SendOptions;
}

export interface NativeFeatureHistoryResult {
  conversationId: string;
  humanRecordId: string;
  assistantRecordId: string;
}

export interface NativeFeatureChatServiceLike {
  isCommandRequest(session: Session): boolean;
  registerCapability(capability: NativeFeatureCapability): () => void;
  sendReply(session: Session, input: NativeFeatureReplyInput): Promise<NativeFeatureHistoryResult | null>;
  recordExchange(session: Session, input: NativeFeatureReplyInput): Promise<NativeFeatureHistoryResult>;
}

declare module 'koishi' {
  interface Context {
    nativeFeatureChat?: NativeFeatureChatServiceLike;
  }
}
