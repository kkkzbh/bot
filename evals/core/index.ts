/**
 * 外循环核心的评测清单。命令行入口按这里的名称查找评测；新增评测在这里登记。
 */
import type { EvalDefinition } from '../framework/harness.js';
import { conduct } from './conduct.js';
import { firstReply } from './first-reply.js';
import { multimodal } from './multimodal.js';
import { session } from './session.js';

/** 全部评测，按名称索引。 */
export const EVALS: Readonly<Record<string, EvalDefinition>> = Object.fromEntries(
    [firstReply, conduct, session, multimodal].map((definition) => [definition.name, definition]),
);
