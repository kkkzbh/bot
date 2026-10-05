import './init.js';

/** ChatLuna's persisted conversation history, the store QQBot reconciles delivered replies into. */
export const { KoishiChatMessageHistory } = require('koishi-plugin-chatluna/llm-core/memory/message') as typeof import('koishi-plugin-chatluna/llm-core/memory/message');
