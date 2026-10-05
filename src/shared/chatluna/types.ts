/** The ChatLuna types QQBot builds on. Plugins import them here rather than from ChatLuna's internal paths. */
export type { ChatLunaService } from 'koishi-plugin-chatluna/services/chat';
export type { ChatLunaTool, ChatLunaToolRunnable } from 'koishi-plugin-chatluna/llm-core/platform/types';
export type { ModelUsagePayload } from 'koishi-plugin-chatluna/llm-core/platform/usage';
export type { PlatformService } from 'koishi-plugin-chatluna/llm-core/platform/service';
export type { PostHandler } from 'koishi-plugin-chatluna/utils/types';
