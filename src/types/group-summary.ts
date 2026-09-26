import 'koishi';

export interface GroupSummaryScope {
  platform: string;
  botSelfId: string;
  groupId: string;
}

export interface GroupSummaryMessage extends GroupSummaryScope {
  id: number;
  platformMessageId: string;
  senderId: string;
  senderName: string;
  capturedAt: number;
  text: string;
  media: Array<{ type: string; description: string }>;
}

export interface GroupSummaryResult extends GroupSummaryScope {
  scopeId: string;
  summary: string;
  messageCount: number;
  startAt: number;
  endAt: number;
  updatedAt: number;
  lastError: Record<string, unknown> | null;
}

export interface GroupSummaryConfig {
  allowedGroups: string[];
  maxMessages: number;
  modelWindowTokens: number;
  maxOutputTokens: number;
  requestTimeoutMs: number;
  prompt: string;
}

export class GroupSummaryError extends Error {
  constructor(readonly stage: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'GroupSummaryError';
  }
}

declare module 'koishi' {
  interface Tables {
    group_summary_message: GroupSummaryMessage;
    group_summary_result: GroupSummaryResult;
  }
}
