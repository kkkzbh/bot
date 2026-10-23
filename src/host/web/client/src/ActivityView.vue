<script setup lang="ts">
/**
 * 活动页：一次运行的状态、用量和每个步骤。要看哪次运行由侧栏的最近活动决定。
 */
import { computed, nextTick, ref, watch } from 'vue';
import { api, formatTime, RUN_STATUS_LABELS, type RunDetail, type RunRecord } from './api';
import RunStep from './RunStep.vue';

/**
 * - `runId`：要显示的运行编号。
 * - `updates`：父组件收到的运行变化，按到达顺序追加；显示中的运行有变化时重新加载详情。
 */
const props = defineProps<{ runId: string; updates: RunRecord[] }>();

/** 运行详情；未加载时为 null。 */
const detail = ref<RunDetail | null>(null);
/** 加载失败的说明；没有错误时为空字符串。 */
const error = ref('');
/** 页面的滚动容器，换一次运行时回到顶部。 */
const page = ref<HTMLElement | null>(null);

/**
 * 触发消息拆成标题和其余部分。任务通知有好几行，只拿第一行当标题。
 */
const triggerLines = computed(() => {
    const text = detail.value?.triggerText ?? '运行详情';
    const [title = '', ...rest] = text.split('\n');
    return { title, rest: rest.join('\n') };
});

/**
 * 加载一次运行的详情。
 *
 * @param id - 运行编号。
 * @param fromTop - 加载后是否滚回顶部；换了一次运行时为 true，同一次运行刷新时为 false。
 */
async function load(id: string, fromTop: boolean): Promise<void> {
    try {
        const next = await api.run(id);
        if (id !== props.runId) {
            return;
        }
        detail.value = next;
        error.value = '';
        if (fromTop) {
            await nextTick();
            page.value?.scrollTo({ top: 0 });
        }
    } catch (cause) {
        error.value = (cause as Error).message;
    }
}

/**
 * 运行状态的显示：正常结束但最后的文字没有经过 `send`、对方什么也没收到时，标为未发出。
 *
 * @param run - 运行。
 * @returns `key` 用于样式，`label` 是显示文本。
 */
function statusOf(run: RunRecord): { key: string; label: string } {
    if (run.status === 'completed' && run.finalText) {
        return { key: 'unsent', label: '未发出' };
    }
    return { key: run.status, label: RUN_STATUS_LABELS[run.status] };
}

/**
 * 运行耗时的显示文本。
 *
 * @param run - 运行。
 * @returns 一分钟内显示秒，保留一位小数；更长显示分钟；进行中返回空字符串。
 */
function duration(run: RunRecord): string {
    if (run.endedAt === null) {
        return '';
    }
    const seconds = (run.endedAt - run.startedAt) / 1000;
    return seconds < 60 ? `${seconds.toFixed(1)} 秒` : `${Math.round(seconds / 60)} 分钟`;
}

watch(
    () => props.runId,
    (id) => void load(id, true),
    { immediate: true },
);

// 显示中的运行开始或结束时刷新详情，保持滚动位置。
watch(
    () => props.updates.length,
    () => {
        if (props.updates.at(-1)?.id === props.runId) {
            void load(props.runId, false);
        }
    },
);
</script>

<template>
    <section ref="page" class="activity">
        <p v-if="error" class="error">{{ error }}</p>
        <article v-if="detail" :key="detail.run.id" class="run-detail">
            <header>
                <h1>{{ triggerLines.title }}</h1>
                <p v-if="triggerLines.rest" class="step-text trigger-rest">
                    {{ triggerLines.rest }}
                </p>
                <dl>
                    <div>
                        <dt>状态</dt>
                        <dd>
                            <span class="status" :data-status="statusOf(detail.run).key">{{
                                statusOf(detail.run).label
                            }}</span>
                        </dd>
                    </div>
                    <div>
                        <dt>开始</dt>
                        <dd>{{ formatTime(detail.run.startedAt) }}</dd>
                    </div>
                    <div v-if="detail.run.endedAt">
                        <dt>耗时</dt>
                        <dd>{{ duration(detail.run) }}</dd>
                    </div>
                    <div>
                        <dt>模型</dt>
                        <dd>{{ detail.run.model }}</dd>
                    </div>
                    <div>
                        <dt>Tokens</dt>
                        <dd>输入 {{ detail.run.tokensIn }}，输出 {{ detail.run.tokensOut }}</dd>
                    </div>
                </dl>
            </header>
            <p v-if="detail.run.error" class="error">
                {{ detail.run.error.message }}
                <template v-if="detail.run.error.status"
                    >（HTTP {{ detail.run.error.status
                    }}<template v-if="detail.run.error.providerCode"
                        >，{{ detail.run.error.providerCode }}</template
                    >）</template
                >
            </p>
            <ol class="steps">
                <RunStep
                    v-for="step in detail.steps"
                    :key="step.seq"
                    :step="step"
                    :context="detail.context"
                />
            </ol>
            <section v-if="detail.run.finalText" class="final-text">
                <h3>没有经过 send 的文字，对方没有收到</h3>
                <p>{{ detail.run.finalText }}</p>
            </section>
        </article>
    </section>
</template>
