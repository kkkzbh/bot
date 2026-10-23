<script setup lang="ts">
/**
 * 模型输入里的一组消息：每条显示角色、正文，以及智能体消息带的工具调用和参数。
 */
import { contentText } from '../../../../core/model.js';
import type { ModelMessage, RunContextMessage } from './api';

/** `entries`：要显示的消息，按交给模型的顺序排列。 */
defineProps<{ entries: readonly RunContextMessage[] }>();

/**
 * 消息角色的显示名称。
 *
 * @param message - 交给模型的消息。
 * @returns 例如 `对方`、`智能体`、`工具结果`。
 */
function roleLabel(message: ModelMessage): string {
    switch (message.role) {
        case 'system':
            return '系统';
        case 'user':
            return contentText(message.content).startsWith('<system-reminder>')
                ? '系统说明'
                : '对方';
        case 'assistant':
            return '智能体';
        case 'tool':
            return '工具结果';
    }
}

/**
 * 消息里的工具调用。
 *
 * @param message - 交给模型的消息。
 * @returns 智能体消息的工具调用；其他消息或没有调用时为空数组。
 */
function toolCalls(message: ModelMessage) {
    return message.role === 'assistant' ? (message.toolCalls ?? []) : [];
}

/**
 * 工具参数的显示文本。
 *
 * @param raw - 模型给出的参数文本。
 * @returns 合法 JSON 时格式化输出，否则原样返回。
 */
function formatArguments(raw: string): string {
    try {
        return JSON.stringify(JSON.parse(raw), null, 2);
    } catch {
        return raw;
    }
}
</script>

<template>
    <ol class="input-messages">
        <li
            v-for="(entry, index) in entries"
            :key="index"
            class="input-message"
            :data-role="entry.message.role"
        >
            <span class="input-role">{{ roleLabel(entry.message) }}</span>
            <p
                v-if="entry.message.content"
                class="input-text"
                v-text="contentText(entry.message.content)"
            />
            <template v-for="call in toolCalls(entry.message)" :key="call.id">
                <p class="input-call">
                    调用 <code>{{ call.name }}</code>
                </p>
                <p class="input-text" v-text="formatArguments(call.arguments)" />
            </template>
        </li>
    </ol>
</template>
