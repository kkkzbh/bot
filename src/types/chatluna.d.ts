import type { Session } from 'koishi';

declare module 'koishi' {
  interface Events {
    'chatluna/before-check-sender'(session: Session): boolean | void | Promise<boolean | void>;
  }
}

import type { ModelContextPayload } from '../plugins/shared/presets/trace.js';
declare module 'koishi' { interface Events { 'qqbot/model-context'(payload: ModelContextPayload): Promise<void> } }
import type { ModelUsagePayload } from 'koishi-plugin-chatluna/llm-core/platform/usage';
declare module 'koishi' { interface Events { 'qqbot/model-usage'(payload: ModelUsagePayload): Promise<void> } }
declare module 'koishi-plugin-chatluna/llm-core/platform/usage' { interface ModelUsageContext { callId?: string; callOrdinal?: number } }

declare module 'koishi' { interface Events { 'qqbot/validate-final-reply'(session: Session): void | Promise<void> } }
