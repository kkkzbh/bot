import type { CallbackManager } from '@langchain/core/callbacks/manager';
import type { Session } from 'koishi';

export const CHATLUNA_AGENT_EVENT = 'chatluna-agent-event';

type AgentAction = { tool: string };
type AgentStep = { action: AgentAction; observation: unknown };
export type AgentEvent =
  | { type: 'tool-call'; actions: AgentAction[] }
  | { type: 'tool-result'; steps: AgentStep[] }
  | { type: 'human-update' }
  | { type: 'round-decision'; canContinue?: boolean }
  | { type: 'done' };

interface AgentCallbackEvent {
  context?: {
    kind?: 'main' | 'subagent';
    requestId?: string;
  };
  event: AgentEvent;
}

export type ChatCallbacksProviderLike = (input: {
  session: Session;
  conversation: { id?: unknown };
  requestId: string;
}) => ReturnType<typeof CallbackManager.fromHandlers> | undefined;
