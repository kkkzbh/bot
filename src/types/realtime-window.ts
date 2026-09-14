import type { BaseMessage } from '@langchain/core/messages';
import type { Session } from 'koishi';

export interface RealtimeWindowItem {
  id: string;
  message: BaseMessage;
  tokens: number;
  original?: string;
}
export interface RealtimeWindowService {
  consume(options: {
    session: Session;
    budget: number;
    count: (message: BaseMessage) => Promise<number>;
    persist: (items: RealtimeWindowItem[]) => Promise<void>;
  }): Promise<void>;
}
declare module 'koishi' {
  interface Context { realtimeWindow: RealtimeWindowService }
}
