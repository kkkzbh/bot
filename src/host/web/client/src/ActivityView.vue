<script setup lang="ts">
/**
 * 活动页：左边是运行列表，右边是选中运行的状态、用量和每个步骤。
 */
import { computed, onMounted, ref, watch } from 'vue';
import {
    api,
    formatTime,
    formatTokens,
    RUN_STATUS_LABELS,
    type RunDetail,
    type RunRecord,
    type RunSummary,
} from './api';
import RunStep from './RunStep.vue';

/** `updates`：父组件收到的运行变化，按到达顺序追加。 */
const props = defineProps<{ updates: RunRecord[] }>();

/** 已加载的运行，最新的在前。 */
const runs = ref<RunSummary[]>([]);
/** 选中的运行编号。 */
const selectedId = ref<string | null>(null);
/** 选中运行的详情；未加载时为 null。 */
const detail = ref<RunDetail | null>(null);
/** 是否可能还有更早的运行可以加载。 */
const hasMore = ref(true);
/** 加载失败的说明；没有错误时为空字符串。 */
const error = ref('');

/** 选中的运行在列表中的那一项；不在列表中时为 null。 */
const selected = computed(() => runs.value.find((run) => run.id === selectedId.value) ?? null);

/**
 * 加载一页运行。
 *
 * @param before - 当前最后一次运行的编号，加载更早的一页并追加；省略时重新加载第一页。
 */
async function load(before?: string): Promise<void> {
    try {
        const page = await api.runs(before);
        runs.value = before ? [...runs.value, ...page.runs] : page.runs;
        hasMore.value = page.runs.length === 50;
        error.value = '';
    } catch (cause) {
        error.value = (cause as Error).message;
    }
}

/**
 * 选中一次运行并加载它的详情。
 *
 * @param id - 运行编号。
 */
async function open(id: string): Promise<void> {
    selectedId.value = id;
    try {
        detail.value = await api.run(id);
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

// 收到运行变化时：列表里已有就合并更新，没有就重新加载第一页；选中的那次运行同时刷新详情。
watch(
    () => props.updates.length,
    () => {
        const update = props.updates.at(-1);
        if (!update) {
            return;
        }
        const index = runs.value.findIndex((run) => run.id === update.id);
        if (index >= 0) {
            runs.value.splice(index, 1, { ...runs.value[index]!, ...update });
        } else {
            void load();
        }
        if (update.id === selectedId.value) {
            void open(update.id);
        }
    },
);

onMounted(() => void load());
</script>

<template>
    <section class="activity">
        <h1 class="page-title">活动</h1>
        <div class="run-list">
            <p v-if="error" class="error">{{ error }}</p>
            <p v-if="runs.length === 0 && !error" class="empty">还没有运行记录。</p>
            <button
                v-for="run in runs"
                :key="run.id"
                type="button"
                class="run-row"
                :class="{ active: run.id === selectedId }"
                @click="open(run.id)"
            >
                <span class="run-time">{{ formatTime(run.startedAt) }}</span>
                <span class="status" :data-status="statusOf(run).key">{{
                    statusOf(run).label
                }}</span>
                <span class="run-trigger">{{ run.triggerText ?? '—' }}</span>
                <span class="run-tokens">{{ formatTokens(run.tokensIn + run.tokensOut) }}</span>
            </button>
            <button
                v-if="hasMore && runs.length > 0"
                type="button"
                class="more"
                @click="load(runs.at(-1)!.id)"
            >
                加载更早的记录
            </button>
        </div>

        <article v-if="detail && selected" class="run-detail">
            <header>
                <h2>{{ detail.triggerText ?? '运行详情' }}</h2>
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
        <p v-else class="run-placeholder empty">选择一条运行记录查看详情。</p>
    </section>
</template>
