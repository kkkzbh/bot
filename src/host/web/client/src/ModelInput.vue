<script setup lang="ts">
/**
 * 一次模型调用的完整输入：系统提示词的各个分段、工具说明，以及之后交给模型的每条消息。
 *
 * 输入是运行上下文的前 `count` 条消息（第 1 条是系统提示词），和发给模型的内容一致。
 * 系统提示词、工具说明和对话历史默认收起，本轮追加的消息直接显示；收起的部分不渲染，
 * 长对话也不会让页面变重。展开一个工具时显示完整的说明和参数，和发给模型的一致。
 */
import { computed, reactive } from 'vue';
import { PROMPT_SECTION_LABELS, type RunContext } from './api';
import InputMessages from './InputMessages.vue';

/** `context`：运行上下文；`count`：这次调用交给模型的消息条数，含系统提示词。 */
const props = defineProps<{ context: RunContext; count: number }>();

/** 展开状态，键是 `system`、`tools`、`history`、`section:<名>`、`tool:<名>`。 */
const expanded = reactive(new Set<string>());

/** 这次调用在系统提示词之后看到的消息。 */
const messages = computed(() => props.context.messages.slice(0, Math.max(props.count - 1, 0)));

/** 其中的对话历史。 */
const history = computed(() => messages.value.filter((entry) => entry.origin === 'history'));

/** 其中本轮追加的消息。 */
const added = computed(() => messages.value.filter((entry) => entry.origin === 'run'));

/** 系统提示词的总字数。 */
const systemLength = computed(() => {
    return props.context.sections.reduce((total, section) => total + section.text.length, 0);
});

/**
 * 切换一项的展开状态。
 *
 * @param key - 展开状态的键。
 */
function toggle(key: string): void {
    if (expanded.has(key)) {
        expanded.delete(key);
    } else {
        expanded.add(key);
    }
}
</script>

<template>
    <div class="model-input">
        <button
            type="button"
            class="fold"
            :aria-expanded="expanded.has('system')"
            @click="toggle('system')"
        >
            系统提示词 · {{ systemLength }} 字
        </button>
        <div v-if="expanded.has('system')" class="fold-body">
            <template v-for="section in context.sections" :key="section.name">
                <button
                    type="button"
                    class="fold"
                    :aria-expanded="expanded.has(`section:${section.name}`)"
                    @click="toggle(`section:${section.name}`)"
                >
                    {{ PROMPT_SECTION_LABELS[section.name] ?? section.name }}
                    <span class="input-meta">{{ section.text.length }} 字</span>
                </button>
                <p
                    v-if="expanded.has(`section:${section.name}`)"
                    class="input-text"
                    v-text="section.text"
                />
            </template>
        </div>

        <button
            type="button"
            class="fold"
            :aria-expanded="expanded.has('tools')"
            @click="toggle('tools')"
        >
            工具说明 · {{ context.tools.length }} 个
        </button>
        <div v-if="expanded.has('tools')" class="fold-body">
            <template v-for="tool in context.tools" :key="tool.name">
                <button
                    type="button"
                    class="fold"
                    :aria-expanded="expanded.has(`tool:${tool.name}`)"
                    @click="toggle(`tool:${tool.name}`)"
                >
                    <code>{{ tool.name }}</code>
                    <span v-if="!expanded.has(`tool:${tool.name}`)" class="input-meta">{{
                        tool.description
                    }}</span>
                </button>
                <div v-if="expanded.has(`tool:${tool.name}`)" class="tool-spec">
                    <p class="input-text" v-text="tool.description" />
                    <p class="input-heading">参数</p>
                    <p
                        class="input-text input-code"
                        v-text="JSON.stringify(tool.parameters, null, 2)"
                    />
                </div>
            </template>
        </div>

        <button
            type="button"
            class="fold"
            :aria-expanded="expanded.has('history')"
            :disabled="history.length === 0"
            @click="toggle('history')"
        >
            对话历史 · {{ history.length }} 条
        </button>
        <InputMessages v-if="expanded.has('history')" class="fold-body" :entries="history" />

        <p class="input-heading">本轮追加 · {{ added.length }} 条</p>
        <InputMessages v-if="added.length > 0" :entries="added" />
    </div>
</template>
