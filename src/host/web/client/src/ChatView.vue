<script setup lang="ts">
/**
 * 对话页：显示对话和系统提示，提供输入框和停止按钮，并对显示出来的消息回传送达确认。
 *
 * 运行期间可以继续发消息：还没被模型读到的消息显示为未读，模型会在当前这批工具执行完后
 * 读到它们，或者在下一轮读到。
 */
import { nextTick, ref, watch } from 'vue';
import { api, formatTime, type ConversationItem } from './api';

/**
 * - `items`：对话项，按到达顺序排列。
 * - `running`：是否有运行在进行，为 true 时显示"正在处理"。
 */
const props = defineProps<{ items: ConversationItem[]; running: boolean }>();
/** `sent`：消息被服务受理后触发，带上新事件，让父组件立即显示，不必等推送。 */
const emit = defineEmits<{ sent: [item: ConversationItem] }>();

/** 输入框内容。 */
const draft = ref('');
/** 发送失败的说明；没有错误时为空字符串。 */
const sendError = ref('');
/** 消息列表元素，用于滚动到底部。 */
const list = ref<HTMLElement | null>(null);
/** 已经发出确认请求的发送记录编号，避免重复确认。 */
const acked = new Set<string>();

/** 等界面更新后滚动到对话底部。 */
async function scrollToEnd(): Promise<void> {
    await nextTick();
    list.value?.scrollTo({ top: list.value.scrollHeight });
}

/**
 * 对页面已经显示、但还没确认送达的消息回传确认。确认失败时移出已确认集合，下次再试。
 *
 * @param items - 当前的全部对话项。
 */
function acknowledge(items: ConversationItem[]): void {
    for (const item of items) {
        if (
            item.type !== 'outbound' ||
            item.outbound.status !== 'intent' ||
            acked.has(item.outbound.id)
        ) {
            continue;
        }
        acked.add(item.outbound.id);
        void api.ack(item.outbound.id).catch(() => acked.delete(item.outbound.id));
    }
}

watch(
    () => props.items,
    (items) => {
        acknowledge(items);
        void scrollToEnd();
    },
    { deep: true, immediate: true },
);

watch(
    () => props.running,
    () => void scrollToEnd(),
);

/**
 * 发送输入框里的消息。
 *
 * 立即清空输入框，以便接着输入下一条；发送失败时把原文放回输入框开头，并显示原因。
 */
async function send(): Promise<void> {
    const text = draft.value.trim();
    if (!text) {
        return;
    }
    draft.value = '';
    sendError.value = '';
    try {
        const result = (await api.send(text, crypto.randomUUID())) as {
            event: Extract<ConversationItem, { type: 'event' }>['event'];
        };
        emit('sent', { type: 'event', ts: result.event.ts, event: result.event });
    } catch (error) {
        sendError.value = (error as Error).message;
        draft.value = draft.value ? `${text}\n${draft.value}` : text;
    }
}

/** 停止当前运行；失败时显示原因。 */
async function stop(): Promise<void> {
    sendError.value = '';
    try {
        await api.interrupt();
    } catch (error) {
        sendError.value = (error as Error).message;
    }
}

/**
 * 自己发出的消息是否还没被模型读到。
 *
 * @param item - 对话项。
 * @returns 网页上的人发出、且还没有运行读取时为 true。
 */
function isUnread(item: ConversationItem): boolean {
    return (
        item.type === 'event' &&
        item.event.source === 'person' &&
        item.event.kind === 'message' &&
        item.event.claimedAt === null
    );
}

/**
 * Enter 发送，Shift+Enter 换行；输入法正在组字时按 Enter 不发送。运行期间按 Esc 停止
 * 当前运行。
 *
 * @param event - 键盘事件。
 */
function onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        void send();
        return;
    }
    if (event.key === 'Escape' && props.running) {
        event.preventDefault();
        void stop();
    }
}
</script>

<template>
    <section class="chat">
        <div ref="list" class="messages" aria-live="polite">
            <p v-if="items.length === 0" class="empty">还没有对话。</p>
            <template
                v-for="item in items"
                :key="item.type === 'event' ? `e:${item.event.id}` : `o:${item.outbound.id}`"
            >
                <p
                    v-if="item.type === 'event' && item.event.kind !== 'message'"
                    class="notice"
                    :class="item.event.kind"
                >
                    {{ item.event.text }}
                </p>
                <div
                    v-else
                    class="message"
                    :class="[item.type === 'event' ? 'mine' : 'theirs', { unread: isUnread(item) }]"
                >
                    <div class="bubble">
                        {{ item.type === 'event' ? item.event.text : item.outbound.text }}
                    </div>
                    <time>
                        {{ isUnread(item) ? `未读 · ${formatTime(item.ts)}` : formatTime(item.ts) }}
                    </time>
                </div>
            </template>
            <p v-if="running" class="typing">正在处理…</p>
        </div>
        <form class="composer" @submit.prevent="send">
            <textarea
                v-model="draft"
                rows="2"
                placeholder="输入消息，Enter 发送，Shift+Enter 换行"
                aria-label="消息"
                @keydown="onKeydown"
            />
            <button v-if="running" type="button" class="stop" title="Esc" @click="stop">
                停止
            </button>
            <button type="submit" :disabled="!draft.trim()">发送</button>
        </form>
        <p v-if="sendError" class="error">{{ sendError }}</p>
    </section>
</template>
