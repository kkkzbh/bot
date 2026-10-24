<script setup lang="ts">
/**
 * 活动页里的一个运行步骤。
 *
 * 模型步骤显示输出文本、每个工具调用及其参数，以及截断提示；工具步骤显示返回结果；补发
 * 步骤显示代为发出的文本；插话步骤显示插入的新消息；压缩步骤显示摘要。没有详情的步骤（模型调用失败）只显示
 * 一行摘要。
 * 模型步骤还可以展开查看这次调用的完整输入。任务工具的结果另外显示成任务条，`read` 看过的
 * 图片显示缩略图。
 */
import { computed, ref } from 'vue';
import {
    fileUrl,
    STEP_KIND_LABELS,
    type RecordedToolCall,
    type RunContext,
    type RunStepRecord,
    type TaskRecord,
} from './api';
import ModelInput from './ModelInput.vue';
import TaskChip from './TaskChip.vue';

/**
 * - `step`：要显示的步骤。
 * - `context`：所在运行的上下文，运行在加载上下文之前就失败时为 null。
 * - `tasks`：活动里提到的任务，键是任务编号，用来显示任务条的标题和状态。
 */
const props = defineProps<{
    step: RunStepRecord;
    context: RunContext | null;
    tasks: ReadonlyMap<string, TaskRecord>;
}>();

/** 任务工具在任务条上的动作。 */
const TASK_TOOL_PREFIXES: Record<string, string> = {
    task_start: '派出任务',
    task_send: '追问任务',
    task_stop: '停止任务',
};

/** 内置工具参数的显示名称；不在表里的参数直接显示参数名。 */
const ARGUMENT_LABELS: Record<string, string> = {
    text: '内容',
    messages: '消息',
    end_turn: '结束本轮',
    query: '关键词',
    limit: '条数',
    file: '文件',
    offset: '起始行',
    command: '命令',
    timeout: '超时（秒）',
    edits: '修改',
    content: '内容',
    title: '标题',
    brief: '任务说明',
    files: '文件',
    task_id: '任务',
    message: '消息',
};

/** 工具参数的一行。 */
interface ArgumentRow {
    /** 参数的显示名称。 */
    readonly label: string;
    /** 参数值的显示文本。 */
    readonly value: string;
}

/** 模型步骤的详情；不是模型步骤或没有详情时为 null。 */
const model = computed(() => {
    return props.step.detail?.kind === 'model' ? props.step.detail : null;
});

/** 是否展开这次模型调用的输入。 */
const showInput = ref(false);

/** 模型调用的输入条数，含系统提示词；不是模型步骤或运行没有上下文时为 null。 */
const inputCount = computed(() => {
    return props.context && model.value ? model.value.inputMessages : null;
});

/** 输入的概要，例如 `系统提示词 + 历史 6 条 + 本轮 2 条`。 */
const inputSummary = computed(() => {
    if (!props.context || inputCount.value === null) {
        return '';
    }
    const seen = props.context.messages.slice(0, inputCount.value - 1);
    const history = seen.filter((entry) => entry.origin === 'history').length;
    const added = seen.length - history;
    return `系统提示词 + 历史 ${history} 条 + 本轮 ${added} 条`;
});

/** 工具步骤的详情；不是工具步骤或没有详情时为 null。 */
const tool = computed(() => {
    return props.step.detail?.kind === 'tool' ? props.step.detail : null;
});

/**
 * 任务工具步骤提到的任务编号，取自工具结果（`已派出任务 t_4f2a91「…」` 等）；不是任务工具
 * 或工具出错时为 null。
 */
const taskId = computed(() => {
    if (!tool.value || !props.step.name || !(props.step.name in TASK_TOOL_PREFIXES)) {
        return null;
    }
    return /\bt_[0-9a-f]{6,}\b/.exec(tool.value.result)?.[0] ?? null;
});

/** `read` 看过的图片的文件编号，取自工具结果 `图片 f_3a9c51d2，…`；不是看图片时为 null。 */
const imageId = computed(() => {
    if (!tool.value || props.step.name !== 'read') {
        return null;
    }
    return /^图片 (f_[0-9a-f]+)，/.exec(tool.value.result)?.[1] ?? null;
});

/** 压缩步骤的详情；不是压缩步骤或没有详情时为 null。 */
const compact = computed(() => {
    return props.step.detail?.kind === 'compact' ? props.step.detail : null;
});

/** 插话步骤的详情；不是插话步骤或没有详情时为 null。 */
const steer = computed(() => {
    return props.step.detail?.kind === 'steer' ? props.step.detail : null;
});

/** 步骤右上角的耗时与用量，例如 `5783 ms · 输入 2587 tokens · 缓存命中 1664 · 输出 40 tokens`。 */
const meta = computed(() => {
    const { durationMs, tokensIn, tokensOut } = props.step;
    const parts = [`${durationMs} ms`];
    if (tokensIn + tokensOut > 0) {
        parts.push(`输入 ${tokensIn} tokens`);
        const cached = model.value?.cachedInputTokens;
        if (cached) {
            parts.push(`缓存命中 ${cached}`);
        }
        parts.push(`输出 ${tokensOut} tokens`);
    }
    return parts.join(' · ');
});

/**
 * 把工具参数转成显示用的行。
 *
 * @param call - 工具调用。
 * @returns 每个参数一行；参数不是对象（例如模型给出了无法解析的文本）时为 null。
 */
function argumentRows(call: RecordedToolCall): ArgumentRow[] | null {
    const args = call.arguments;
    if (args === null || typeof args !== 'object' || Array.isArray(args)) {
        return null;
    }
    return Object.entries(args).map(([key, value]) => ({
        label: ARGUMENT_LABELS[key] ?? key,
        value: formatValue(value),
    }));
}

/**
 * 参数值的显示文本。
 *
 * @param value - 参数值。
 * @returns 布尔值显示为是或否，字符串原样显示；数组每项一行并编号，`send` 的图片、文件和
 *   HTML 卡片写成一行说明；其他值显示为 JSON。
 */
function formatValue(value: unknown): string {
    if (typeof value === 'boolean') {
        return value ? '是' : '否';
    }
    if (typeof value === 'string') {
        return value;
    }
    if (Array.isArray(value)) {
        return value.map((item, index) => `${index + 1}. ${formatItem(item)}`).join('\n');
    }
    return JSON.stringify(value);
}

/**
 * 数组参数里一项的显示文本。
 *
 * @param item - 一项。
 * @returns 字符串原样显示；`send` 的图片、文件写成 `[图片] 引用 · 说明`，HTML 卡片写成
 *   `[HTML 卡片] 标题（字数）`；`edit` 的修改写成原文到新文；其他显示为 JSON。
 */
function formatItem(item: unknown): string {
    if (typeof item === 'string') {
        return item;
    }
    const record = (item ?? {}) as Record<string, unknown>;
    if (record.type === 'image' || record.type === 'file') {
        const label = record.type === 'image' ? '[图片]' : '[文件]';
        return [`${label} ${String(record.file)}`, record.caption ? String(record.caption) : '']
            .filter(Boolean)
            .join(' · ');
    }
    if (record.type === 'html') {
        return `[HTML 卡片] ${String(record.title)}（${String(record.html ?? '').length} 字）`;
    }
    if (typeof record.oldText === 'string' && typeof record.newText === 'string') {
        return `${record.oldText}\n   → ${record.newText}`;
    }
    return JSON.stringify(item);
}
</script>

<template>
    <li class="step">
        <div class="step-head">
            <span class="step-kind">{{ STEP_KIND_LABELS[step.kind] }}</span>
            <span v-if="step.kind === 'tool' && step.name" class="step-name">{{ step.name }}</span>
            <span class="step-meta">{{ meta }}</span>
        </div>

        <template v-if="model">
            <template v-if="context && inputCount !== null">
                <button
                    type="button"
                    class="fold step-input"
                    :aria-expanded="showInput"
                    @click="showInput = !showInput"
                >
                    本次输入 · {{ inputSummary }}
                </button>
                <ModelInput v-if="showInput" :context="context" :count="inputCount" />
            </template>
            <p v-if="model.finishReason === 'length'" class="step-warning">
                输出达到长度上限，被截断。
            </p>
            <div v-if="model.text" class="step-block">
                <h4>文本</h4>
                <p class="step-text">{{ model.text }}</p>
            </div>
            <div v-for="(call, index) in model.toolCalls" :key="index" class="step-block">
                <h4>
                    调用
                    <code>{{ call.name }}</code>
                </h4>
                <dl v-if="argumentRows(call)?.length" class="arguments">
                    <div v-for="row in argumentRows(call)" :key="row.label">
                        <dt>{{ row.label }}</dt>
                        <dd>{{ row.value }}</dd>
                    </div>
                </dl>
                <p v-else-if="argumentRows(call) === null" class="step-text">
                    参数无法解析：{{ call.arguments }}
                </p>
            </div>
            <p v-if="!model.text && model.toolCalls.length === 0" class="step-text muted">无输出</p>
        </template>

        <template v-else-if="tool">
            <TaskChip
                v-if="taskId"
                :task-id="taskId"
                :task="tasks.get(taskId) ?? null"
                :prefix="TASK_TOOL_PREFIXES[step.name!]"
            />
            <img v-if="imageId" class="step-image" :src="fileUrl(imageId)" alt="" loading="lazy" />
            <p class="step-text" :class="{ muted: taskId }">{{ tool.result }}</p>
        </template>

        <template v-else-if="steer">
            <p class="step-text muted">运行期间对方发来的新消息，插进本轮交给模型。</p>
            <p v-for="(message, index) in steer.messages" :key="index" class="step-text">
                {{ message }}
            </p>
        </template>

        <template v-else-if="compact">
            <p class="step-text muted">
                对话记录约 {{ compact.tokensBefore }} tokens，超过压缩阈值，开始新的段落：保留最近
                {{ compact.kept }} 条，{{ compact.summary ? '较早的' : '直接丢弃较早的' }}
                {{ compact.dropped }} 条{{ compact.summary ? '由下面的摘要代替' : '' }}。
            </p>
            <p v-if="compact.summary" class="step-text">{{ compact.summary }}</p>
        </template>

        <p v-else class="step-text">{{ step.summary }}</p>

        <p v-if="step.error" class="error">{{ step.error.message }}</p>
    </li>
</template>
