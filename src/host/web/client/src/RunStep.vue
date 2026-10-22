<script setup lang="ts">
/**
 * 活动页里的一个运行步骤。
 *
 * 模型步骤显示输出文本、每个工具调用及其参数，以及截断提示；工具步骤显示返回结果；补发
 * 步骤显示代为发出的文本；插话步骤显示插入的主人消息。没有详情的旧步骤只显示一行摘要。
 * 模型步骤还可以展开查看这次调用的完整输入。
 */
import { computed, ref } from 'vue';
import {
    STEP_KIND_LABELS,
    type RecordedToolCall,
    type RunContext,
    type RunStepRecord,
} from './api';
import ModelInput from './ModelInput.vue';

/** `step`：要显示的步骤；`context`：所在运行的上下文，旧运行没有时为 null。 */
const props = defineProps<{ step: RunStepRecord; context: RunContext | null }>();

/** 内置工具参数的显示名称；不在表里的参数直接显示参数名。 */
const ARGUMENT_LABELS: Record<string, string> = {
    text: '内容',
    end_turn: '结束本轮',
    query: '关键词',
    limit: '条数',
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

/** 模型调用的输入条数，含系统提示词；没有保存输入时为 null。 */
const inputCount = computed(() => {
    const count = model.value?.inputMessages;
    return props.context && count !== undefined ? count : null;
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

/** 补发步骤的详情；不是补发步骤或没有详情时为 null。 */
const fallback = computed(() => {
    return props.step.detail?.kind === 'fallback_send' ? props.step.detail : null;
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
 * @returns 布尔值显示为是或否，字符串原样显示，其他值显示为 JSON。
 */
function formatValue(value: unknown): string {
    if (typeof value === 'boolean') {
        return value ? '是' : '否';
    }
    if (typeof value === 'string') {
        return value;
    }
    return JSON.stringify(value);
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

        <p v-else-if="tool" class="step-text">{{ tool.result }}</p>

        <template v-else-if="fallback">
            <p class="step-text muted">模型没有调用 send，下面的文本作为回复发出。</p>
            <p class="step-text">{{ fallback.text }}</p>
        </template>

        <template v-else-if="steer">
            <p class="step-text muted">运行期间主人发来的新消息，插进本轮交给模型。</p>
            <p v-for="(message, index) in steer.messages" :key="index" class="step-text">
                {{ message }}
            </p>
        </template>

        <p v-else class="step-text">{{ step.summary }}</p>

        <p v-if="step.error" class="error">{{ step.error.message }}</p>
    </li>
</template>
