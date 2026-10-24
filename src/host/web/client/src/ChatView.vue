<script setup lang="ts">
/**
 * 对话页：显示对话和系统提示，提供输入框和停止按钮，并对显示出来的消息回传送达确认。
 *
 * 还没有对话时，问候语和两行高的输入框一起居中，模型名显示在输入框里；有对话后输入框
 * 收成一行固定在底部，模型名移到输入框下方。自己的消息放在右侧的气泡里，智能体的回复
 * 直接排在正文栏里：文字按 Markdown 显示，图片和文件显示成缩略图和文件卡片，HTML 卡片在
 * 沙箱里显示。派出的任务和任务每一轮的结束显示成一行任务条，点击打开任务页；任务通知的
 * 原文是给智能体看的，不在这里显示。
 *
 * 可以附带图片和文件：点回形针选择、粘贴或拖进输入框，选中后立即上传，发送时带上文件编号。
 *
 * 运行期间可以继续发消息：还没被模型读到的消息显示为未读，模型会在当前这批工具执行完后
 * 读到它们，或者在下一轮读到。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ArrowUp, LoaderCircle, Paperclip, Square, X } from '@lucide/vue';
import {
    api,
    firstLine,
    formatBytes,
    formatTime,
    type ConversationItem,
    type FileRecord,
    type TaskRecord,
} from './api';
import FileAttachments from './FileAttachments.vue';
import HtmlCard from './HtmlCard.vue';
import MarkdownText from './MarkdownText.vue';
import SparkMark from './SparkMark.vue';
import TaskChip from './TaskChip.vue';

/**
 * - `items`：对话项，按到达顺序排列。
 * - `tasks`：最近的任务，派出的时刻在对话里显示一条任务条。
 * - `running`：是否有运行在进行，为 true 时显示"正在处理"。
 * - `model`：主智能体使用的模型名，显示在输入框里；未加载时为空字符串。
 */
const props = defineProps<{
    items: ConversationItem[];
    tasks: TaskRecord[];
    running: boolean;
    model: string;
}>();

/** 对话里显示的一项：对话项，或派出任务的任务条。 */
type Entry =
    | { readonly type: 'item'; readonly key: string; readonly item: ConversationItem }
    | { readonly type: 'dispatch'; readonly key: string; readonly task: TaskRecord };
/** `sent`：消息被服务受理后触发，带上新事件，让父组件立即显示，不必等推送。 */
const emit = defineEmits<{ sent: [item: ConversationItem] }>();

/** 一次最多附带的文件数，和服务端一致。 */
const MAX_ATTACHMENTS = 10;

/** 输入框里待发送的一个附件。 */
interface PendingAttachment {
    /** 页面内的编号。 */
    readonly key: string;
    /** 文件名。 */
    readonly name: string;
    /** 字节数。 */
    readonly size: number;
    /** 上传完成后的文件记录；上传中或失败时为 null。 */
    file: FileRecord | null;
    /** 上传失败的原因；没有失败时为空字符串。 */
    error: string;
}

/** 输入框内容。 */
const draft = ref('');
/** 待发送的附件。 */
const pending = ref<PendingAttachment[]>([]);
/** 发送失败的说明；没有错误时为空字符串。 */
const sendError = ref('');
/** 是否有文件拖到输入框上方。 */
const dragging = ref(false);
/** 消息列表元素，用于滚动到底部。 */
const list = ref<HTMLElement | null>(null);
/** 输入框元素，用于随内容调整高度。 */
const input = ref<HTMLTextAreaElement | null>(null);
/** 选择文件的隐藏输入框。 */
const picker = ref<HTMLInputElement | null>(null);
/** 已经发出确认请求的发送记录编号，避免重复确认。 */
const acked = new Set<string>();

/** 是否还没有对话。 */
const fresh = computed(() => props.items.length === 0);

/** 任务按编号索引，任务条用来显示标题和状态。 */
const taskById = computed(() => new Map(props.tasks.map((task) => [task.id, task])));

/**
 * 对话加上派出任务的任务条：这段对话渠道里、在已加载的最早一项之后派出的任务，按派出时间插在
 * 对话项之间。
 */
const entries = computed<Entry[]>(() => {
    const first = props.items[0];
    const channel = first?.type === 'event' ? first.event.channel : first?.outbound.channel;
    const dispatched = props.tasks
        .filter((task) => task.channel === channel && task.createdAt >= (first?.ts ?? 0))
        .sort((left, right) => left.createdAt - right.createdAt);
    const result: Entry[] = [];
    let next = 0;
    for (const item of props.items) {
        while (next < dispatched.length && dispatched[next]!.createdAt <= item.ts) {
            const task = dispatched[next++]!;
            result.push({ type: 'dispatch', key: `d:${task.id}`, task });
        }
        result.push({
            type: 'item',
            key: item.type === 'event' ? `e:${item.event.id}` : `o:${item.outbound.id}`,
            item,
        });
    }
    for (const task of dispatched.slice(next)) {
        result.push({ type: 'dispatch', key: `d:${task.id}`, task });
    }
    return result;
});

/**
 * 任务通知第一行里任务标题之后的部分，例如 `第 1 轮完成，用时 2 分 30 秒`。
 *
 * @param text - 通知原文，第一行形如 `任务 t_4f2a91「标题」第 1 轮完成，用时 2 分 30 秒。`。
 * @returns 去掉句号的结果说明；格式不符时返回第一行。
 */
function noticeResult(text: string): string {
    const line = firstLine(text);
    const end = line.indexOf('」');
    return (end >= 0 ? line.slice(end + 1) : line).replace(/[。：:].*$/, '');
}

/** 是否还有附件在上传。 */
const uploading = computed(() => pending.value.some((item) => !item.file && !item.error));

/** 是否可以发送：有文字或已上传的附件，并且没有附件在上传。 */
const canSend = computed(
    () =>
        !uploading.value &&
        (draft.value.trim().length > 0 || pending.value.some((item) => item.file)),
);

/** 空对话时的问候语，按当前时段变化。 */
const greeting = computed(() => {
    const hour = new Date().getHours();
    if (hour >= 5 && hour < 11) {
        return '早上好';
    }
    if (hour >= 11 && hour < 13) {
        return '中午好';
    }
    if (hour >= 13 && hour < 18) {
        return '下午好';
    }
    return '晚上好';
});

/** 等界面更新后让输入框高度贴合内容，超过样式里的最大高度后改为滚动。 */
async function fitInput(): Promise<void> {
    await nextTick();
    const element = input.value;
    if (!element) {
        return;
    }
    element.style.height = 'auto';
    element.style.height = `${element.scrollHeight}px`;
}

watch(draft, () => void fitInput());

/** 等界面更新后滚动到对话底部。 */
async function scrollToEnd(): Promise<void> {
    await nextTick();
    list.value?.scrollTo({ top: list.value.scrollHeight });
}

/** 离底部多近时，内容变高后会继续贴着底部（像素）。 */
const STICK_DISTANCE = 600;
/** 上次滚动后是否在底部附近。 */
let nearBottom = true;

/** 滚动时记下是否在底部附近。 */
function onScroll(): void {
    const element = list.value;
    if (element) {
        nearBottom =
            element.scrollHeight - element.scrollTop - element.clientHeight < STICK_DISTANCE;
    }
}

/**
 * 对话内容变高时（图片加载完、HTML 卡片按内容调整高度）：如果原本就在底部附近，继续滚到
 * 底部；看历史消息时不动。卡片的高度在加载之后才由卡片里的页面报告，所以监听尺寸变化，而不
 * 是加载事件。
 */
const resizeObserver = new ResizeObserver(() => {
    if (nearBottom) {
        list.value?.scrollTo({ top: list.value.scrollHeight });
    }
});
/** 对话内容元素，监听它的尺寸变化。 */
const thread = ref<HTMLElement | null>(null);

onMounted(() => {
    if (thread.value) {
        resizeObserver.observe(thread.value);
    }
});
onBeforeUnmount(() => resizeObserver.disconnect());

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
 * 加入附件并立即上传。超过上限的部分不加入，并提示。
 *
 * @param files - 选中、粘贴或拖进来的文件。
 */
function addFiles(files: readonly File[]): void {
    const room = MAX_ATTACHMENTS - pending.value.length;
    if (files.length > room) {
        sendError.value = `一次最多附带 ${MAX_ATTACHMENTS} 个文件。`;
    }
    for (const file of files.slice(0, Math.max(room, 0))) {
        const entry: PendingAttachment = {
            key: crypto.randomUUID(),
            name: file.name || '粘贴的图片.png',
            size: file.size,
            file: null,
            error: '',
        };
        pending.value.push(entry);
        const reactiveEntry = pending.value.at(-1)!;
        void api
            .upload(file.name ? file : new File([file], entry.name, { type: file.type }))
            .then(({ file: record }) => {
                reactiveEntry.file = record;
            })
            .catch((error: Error) => {
                reactiveEntry.error = error.message;
            });
    }
}

/**
 * 移除一个待发送的附件。
 *
 * @param key - 附件在页面内的编号。
 */
function removeAttachment(key: string): void {
    pending.value = pending.value.filter((item) => item.key !== key);
}

/** 文件选择框选好文件后加入附件，并清空选择框以便再次选择同一个文件。 */
function onPick(): void {
    const element = picker.value;
    if (!element?.files) {
        return;
    }
    addFiles([...element.files]);
    element.value = '';
}

/**
 * 粘贴图片或文件时加入附件；只粘贴文字时照常处理。
 *
 * @param event - 粘贴事件。
 */
function onPaste(event: ClipboardEvent): void {
    const files = [...(event.clipboardData?.files ?? [])];
    if (files.length === 0) {
        return;
    }
    event.preventDefault();
    addFiles(files);
}

/**
 * 文件拖进输入框时加入附件。
 *
 * @param event - 放下事件。
 */
function onDrop(event: DragEvent): void {
    dragging.value = false;
    const files = [...(event.dataTransfer?.files ?? [])];
    if (files.length > 0) {
        addFiles(files);
    }
}

/**
 * 发送输入框里的消息和已上传的附件。
 *
 * 立即清空输入框和附件，以便接着输入下一条；发送失败时把原文和附件放回去，并显示原因。
 */
async function send(): Promise<void> {
    if (!canSend.value) {
        return;
    }
    const text = draft.value.trim();
    const attachments = pending.value.filter((item) => item.file);
    draft.value = '';
    pending.value = pending.value.filter((item) => !item.file);
    sendError.value = '';
    try {
        const result = (await api.send(
            text,
            attachments.map((item) => item.file!.id),
            crypto.randomUUID(),
        )) as { event: Extract<ConversationItem, { type: 'event' }>['event'] };
        emit('sent', { type: 'event', ts: result.event.ts, event: result.event });
    } catch (error) {
        sendError.value = (error as Error).message;
        draft.value = draft.value ? `${text}\n${draft.value}` : text;
        pending.value = [...attachments, ...pending.value];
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
    <section class="chat" :class="{ fresh }">
        <div ref="list" class="messages" aria-live="polite" @scroll.passive="onScroll">
            <div ref="thread" class="thread">
                <div v-if="fresh" class="welcome">
                    <SparkMark />
                    <h1>{{ greeting }}</h1>
                </div>
                <template v-for="entry in entries" :key="entry.key">
                    <div v-if="entry.type === 'dispatch'" class="task-notice">
                        <TaskChip :task-id="entry.task.id" :task="entry.task" prefix="派出任务" />
                    </div>
                    <template
                        v-for="item in entry.type === 'item' ? [entry.item] : []"
                        :key="entry.key"
                    >
                        <div v-if="item.type === 'event' && item.event.task" class="task-notice">
                            <TaskChip
                                :task-id="item.event.task.taskId"
                                :task="taskById.get(item.event.task.taskId) ?? null"
                                :label="noticeResult(item.event.text)"
                                hide-status
                            />
                        </div>
                        <p
                            v-else-if="item.type === 'event' && item.event.kind !== 'message'"
                            class="notice"
                            :class="item.event.kind"
                        >
                            {{ item.event.text }}
                        </p>
                        <div
                            v-else-if="item.type === 'event'"
                            class="message mine"
                            :class="{ unread: isUnread(item) }"
                        >
                            <div class="mine-body">
                                <FileAttachments
                                    v-if="item.event.attachments.length > 0"
                                    :files="item.event.attachments"
                                />
                                <div v-if="item.event.text" class="bubble">
                                    {{ item.event.text }}
                                </div>
                            </div>
                            <time>
                                {{
                                    isUnread(item)
                                        ? `未读 · ${formatTime(item.ts)}`
                                        : formatTime(item.ts)
                                }}
                            </time>
                        </div>
                        <div v-else class="message theirs" :data-kind="item.outbound.kind">
                            <div class="bubble">
                                <MarkdownText
                                    v-if="item.outbound.kind === 'text'"
                                    :text="item.outbound.text"
                                />
                                <HtmlCard
                                    v-else-if="item.outbound.kind === 'html'"
                                    :title="item.outbound.title ?? 'HTML'"
                                    :html="item.outbound.text"
                                />
                                <FileAttachments
                                    v-else-if="item.outbound.file"
                                    :files="[item.outbound.file]"
                                    :caption="item.outbound.text"
                                />
                            </div>
                            <time>{{ formatTime(item.ts) }}</time>
                        </div>
                    </template>
                </template>
                <p v-if="running" class="thinking">
                    <SparkMark />
                    <span class="shimmer">正在处理…</span>
                </p>
            </div>
        </div>
        <div class="composer-dock">
            <form
                class="composer"
                :class="{ dragging }"
                @submit.prevent="send"
                @dragover.prevent="dragging = true"
                @dragleave="dragging = false"
                @drop.prevent="onDrop"
            >
                <ul v-if="pending.length > 0" class="pending-files">
                    <li
                        v-for="item in pending"
                        :key="item.key"
                        class="pending-file"
                        :class="{ failed: item.error }"
                        :title="item.error || item.name"
                    >
                        <LoaderCircle
                            v-if="!item.file && !item.error"
                            class="spin"
                            :size="14"
                            :stroke-width="2"
                        />
                        <span class="pending-name">{{ item.name }}</span>
                        <span class="pending-size">{{
                            item.error ? '上传失败' : formatBytes(item.size)
                        }}</span>
                        <button
                            type="button"
                            class="pending-remove"
                            aria-label="移除附件"
                            @click="removeAttachment(item.key)"
                        >
                            <X :size="13" :stroke-width="2" />
                        </button>
                    </li>
                </ul>
                <div class="composer-row">
                    <button
                        type="button"
                        class="icon-button attach"
                        title="附带图片或文件"
                        aria-label="附带图片或文件"
                        @click="picker?.click()"
                    >
                        <Paperclip :size="18" :stroke-width="1.8" />
                    </button>
                    <input ref="picker" type="file" multiple hidden @change="onPick" />
                    <textarea
                        ref="input"
                        v-model="draft"
                        rows="1"
                        placeholder="发消息…"
                        aria-label="消息"
                        @keydown="onKeydown"
                        @paste="onPaste"
                    />
                    <div class="composer-bar">
                        <span v-if="fresh && model" class="composer-model">{{ model }}</span>
                        <button
                            v-if="running && !draft.trim() && pending.length === 0"
                            type="button"
                            class="send stop"
                            title="停止（Esc）"
                            aria-label="停止"
                            @click="stop"
                        >
                            <Square :size="12" fill="currentColor" :stroke-width="0" />
                        </button>
                        <button
                            v-else
                            type="submit"
                            class="send"
                            title="发送（Enter）"
                            aria-label="发送"
                            :disabled="!canSend"
                        >
                            <ArrowUp :size="17" :stroke-width="2.2" />
                        </button>
                    </div>
                </div>
            </form>
            <p v-if="sendError" class="error">{{ sendError }}</p>
            <p v-else-if="!fresh && model" class="composer-note">{{ model }}</p>
        </div>
    </section>
</template>
