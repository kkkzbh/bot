<script setup lang="ts">
/**
 * 任务页：派给 Codex 的任务列表，以及一个任务的详情。列表和详情都显示执行者最近一轮用的模型和
 * 思考程度；某一轮的配置和最近一轮不同时，在那一轮上单独标出。
 *
 * 详情包括每一轮交给它的内容、结果、核实过的交付物、没做完的事，以及过程中的进展（说明、
 * 执行的命令、改动的文件）。每一轮都链到发起它的活动和处理结果的活动。进行中的任务实时
 * 更新，可以停止当前一轮。
 */
import { computed, ref, watch } from 'vue';
import { Square } from '@lucide/vue';
import {
    activityHref,
    api,
    describeConfig,
    EFFORT_LABELS,
    firstLine,
    formatDuration,
    formatTime,
    SANDBOX_LABELS,
    TASK_ITEM_LABELS,
    TASK_STATUS_LABELS,
    TURN_STATUS_LABELS,
    type FileRecord,
    type TaskDetail,
    type TaskItemRecord,
    type ActivityLink,
    type TaskRecord,
    type TaskTurnRecord,
} from './api';
import FileAttachments from './FileAttachments.vue';

/**
 * - `taskId`：要看的任务编号；为 null 时只显示列表。
 * - `updates`：父组件收到的任务变化，按到达顺序追加。
 */
const props = defineProps<{
    taskId: string | null;
    updates: { task: TaskRecord; item: TaskItemRecord | null }[];
}>();
/** `open`：点了列表里的一个任务。 */
const emit = defineEmits<{ open: [taskId: string] }>();

/** 任务列表，最近变化的在前。 */
const tasks = ref<TaskRecord[]>([]);
/** 显示中的任务详情；未加载时为 null。 */
const detail = ref<TaskDetail | null>(null);
/** 加载或操作失败的说明。 */
const error = ref('');
/** 是否正在请求停止。 */
const stopping = ref(false);

/** 加载任务列表。 */
async function loadList(): Promise<void> {
    try {
        tasks.value = (await api.tasks()).tasks;
        error.value = '';
    } catch (cause) {
        error.value = (cause as Error).message;
    }
}

/**
 * 加载一个任务的详情。
 *
 * @param id - 任务编号。
 */
async function loadDetail(id: string): Promise<void> {
    try {
        const next = await api.task(id);
        if (props.taskId === id) {
            detail.value = next;
            error.value = '';
        }
    } catch (cause) {
        error.value = (cause as Error).message;
    }
}

/** 停止显示中的任务当前的一轮。 */
async function stop(): Promise<void> {
    if (!detail.value) {
        return;
    }
    stopping.value = true;
    try {
        await api.stopTask(detail.value.task.id);
    } catch (cause) {
        error.value = (cause as Error).message;
    } finally {
        stopping.value = false;
    }
}

/**
 * 一轮的用时。
 *
 * @param turn - 一轮。
 * @returns 例如 `42 秒`、`3 分 12 秒`；进行中时为空字符串。
 */
function duration(turn: TaskTurnRecord): string {
    if (turn.endedAt === null) {
        return '';
    }
    const seconds = Math.round((turn.endedAt - turn.startedAt) / 1000);
    return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

/**
 * 一轮里登记进文件库的交付物。
 *
 * @param turn - 一轮。
 * @returns 文件记录。
 */
function deliveredFiles(turn: TaskTurnRecord): FileRecord[] {
    return turn.deliverables.flatMap((item) => (item.file ? [item.file] : []));
}

/**
 * 一轮里有问题、没能登记的交付物，例如报告里提到但文件不存在。
 *
 * @param turn - 一轮。
 * @returns 有问题的交付物。
 */
function problems(turn: TaskTurnRecord): TaskTurnRecord['deliverables'] {
    return turn.deliverables.filter((item) => !item.file && item.problem);
}

/**
 * 活动链接的显示文本。
 *
 * @param link - 活动链接。
 * @returns 活动第一次运行的触发消息的第一行。
 */
function linkTitle(link: ActivityLink): string {
    return firstLine(link.title) || '活动';
}

/**
 * 一轮的配置和任务当前的配置不同时的说明，例如两轮之间换了模型。
 *
 * @param turn - 一轮。
 * @returns 例如 `gpt-6-luna · 思考程度高`；相同或没有记录时为空字符串。
 */
function turnConfig(turn: TaskTurnRecord): string {
    const current = detail.value?.task.config;
    if (!turn.config || !current) {
        return '';
    }
    const text = describeConfig(turn.config);
    return text === describeConfig(current) ? '' : text;
}

/** 显示中的任务各轮合计的用时和 tokens；还有一轮在进行时不算用时。 */
const totals = computed(() => {
    const turns = detail.value?.turns ?? [];
    return {
        durationMs: turns.some((turn) => turn.endedAt === null)
            ? null
            : turns.reduce((sum, turn) => sum + (turn.endedAt! - turn.startedAt), 0),
        tokensIn: turns.reduce((sum, turn) => sum + turn.tokensIn, 0),
        tokensOut: turns.reduce((sum, turn) => sum + turn.tokensOut, 0),
    };
});

/** 按轮次分组的进展。 */
const itemsByTurn = computed(() => {
    const groups = new Map<number, TaskItemRecord[]>();
    for (const item of detail.value?.items ?? []) {
        groups.set(item.turnSeq, [...(groups.get(item.turnSeq) ?? []), item]);
    }
    return groups;
});

watch(
    () => props.taskId,
    (id) => {
        detail.value = null;
        if (id) {
            void loadDetail(id);
        } else {
            void loadList();
        }
    },
    { immediate: true },
);

// 任务有变化时：列表合并状态；显示中的任务追加进展或刷新详情。
watch(
    () => props.updates.length,
    () => {
        const update = props.updates.at(-1);
        if (!update) {
            return;
        }
        const index = tasks.value.findIndex((task) => task.id === update.task.id);
        if (index >= 0) {
            tasks.value.splice(index, 1);
        }
        tasks.value.unshift(update.task);
        if (!detail.value || detail.value.task.id !== update.task.id) {
            return;
        }
        if (update.item) {
            detail.value = {
                ...detail.value,
                task: update.task,
                items: [...detail.value.items, update.item],
            };
        } else {
            void loadDetail(update.task.id);
        }
    },
);
</script>

<template>
    <section class="activity tasks">
        <p v-if="error" class="error">{{ error }}</p>
        <article v-if="taskId && detail" :key="detail.task.id" class="run-detail task-detail">
            <header>
                <h1>{{ detail.task.title }}</h1>
                <dl>
                    <div>
                        <dt>状态</dt>
                        <dd>
                            <span class="status" :data-status="detail.task.status">{{
                                TASK_STATUS_LABELS[detail.task.status]
                            }}</span>
                        </dd>
                    </div>
                    <div>
                        <dt>编号</dt>
                        <dd>{{ detail.task.id }}</dd>
                    </div>
                    <div>
                        <dt>执行者</dt>
                        <dd>{{ detail.task.runner }}</dd>
                    </div>
                    <template v-if="detail.task.config">
                        <div>
                            <dt>模型</dt>
                            <dd>{{ detail.task.config.model }}</dd>
                        </div>
                        <div>
                            <dt>思考程度</dt>
                            <dd>
                                {{
                                    EFFORT_LABELS[detail.task.config.effort] ??
                                    detail.task.config.effort
                                }}
                            </dd>
                        </div>
                        <div>
                            <dt>沙箱</dt>
                            <dd>
                                {{
                                    SANDBOX_LABELS[detail.task.config.sandbox] ??
                                    detail.task.config.sandbox
                                }}
                            </dd>
                        </div>
                    </template>
                    <div>
                        <dt>创建</dt>
                        <dd>{{ formatTime(detail.task.createdAt) }}</dd>
                    </div>
                    <div v-if="totals.durationMs !== null">
                        <dt>共用时</dt>
                        <dd>
                            {{ formatDuration(totals.durationMs)
                            }}<template v-if="detail.turns.length > 1"
                                >，{{ detail.turns.length }} 轮</template
                            >
                        </dd>
                    </div>
                    <div v-if="totals.tokensIn + totals.tokensOut > 0">
                        <dt>Tokens</dt>
                        <dd>输入 {{ totals.tokensIn }}，输出 {{ totals.tokensOut }}</dd>
                    </div>
                </dl>
                <button
                    v-if="detail.task.status === 'running'"
                    type="button"
                    class="task-stop"
                    :disabled="stopping"
                    @click="stop"
                >
                    <Square :size="10" fill="currentColor" :stroke-width="0" />
                    停止这一轮
                </button>
            </header>
            <ol class="steps">
                <li v-for="turn in detail.turns" :key="turn.seq" class="step task-turn">
                    <div class="step-head">
                        <span class="step-kind">第 {{ turn.seq }} 轮</span>
                        <span class="status" :data-status="turn.status">{{
                            TURN_STATUS_LABELS[turn.status]
                        }}</span>
                        <span class="step-meta">
                            {{ formatTime(turn.startedAt) }}
                            <template v-if="duration(turn)"> · {{ duration(turn) }}</template>
                            <template v-if="turn.tokensIn + turn.tokensOut > 0">
                                · 输入 {{ turn.tokensIn }} · 输出 {{ turn.tokensOut }} tokens
                            </template>
                            <template v-if="turnConfig(turn)"> · {{ turnConfig(turn) }}</template>
                        </span>
                    </div>
                    <p v-if="turn.startedIn || turn.handledBy" class="task-turn-links">
                        <a v-if="turn.startedIn" :href="activityHref(turn.startedIn.activityId)"
                            >发起：「{{ linkTitle(turn.startedIn) }}」</a
                        >
                        <a
                            v-if="
                                turn.handledBy &&
                                turn.handledBy.activityId !== turn.startedIn?.activityId
                            "
                            :href="activityHref(turn.handledBy.activityId)"
                            >处理结果：「{{ linkTitle(turn.handledBy) }}」</a
                        >
                    </p>
                    <div class="step-block">
                        <h4>交给它的内容</h4>
                        <p class="step-text">{{ turn.input }}</p>
                    </div>
                    <div v-if="turn.report" class="step-block">
                        <h4>它的总结</h4>
                        <p class="step-text">{{ turn.report.summary }}</p>
                    </div>
                    <div v-if="deliveredFiles(turn).length > 0" class="step-block">
                        <h4>交付物</h4>
                        <FileAttachments :files="deliveredFiles(turn)" />
                    </div>
                    <div v-if="problems(turn).length > 0" class="step-block task-problems">
                        <h4>没能登记的交付物</h4>
                        <ul>
                            <li v-for="item in problems(turn)" :key="item.path">
                                {{ item.path }}：{{ item.problem }}
                            </li>
                        </ul>
                    </div>
                    <div v-if="turn.report?.unresolved.length" class="step-block">
                        <h4>没做完或需要决定的</h4>
                        <p class="step-text">{{ turn.report.unresolved.join('\n') }}</p>
                    </div>
                    <p v-if="turn.error" class="error">{{ turn.error.message }}</p>
                    <details
                        v-if="itemsByTurn.get(turn.seq)?.length"
                        class="task-items"
                        :open="turn.status === 'running'"
                    >
                        <summary>过程 · {{ itemsByTurn.get(turn.seq)!.length }} 条</summary>
                        <ol>
                            <li
                                v-for="item in itemsByTurn.get(turn.seq)"
                                :key="item.seq"
                                class="task-item"
                                :data-kind="item.kind"
                            >
                                <span class="task-item-kind">{{
                                    TASK_ITEM_LABELS[item.kind] ?? item.kind
                                }}</span>
                                <pre class="task-item-text">{{ item.text }}</pre>
                            </li>
                        </ol>
                    </details>
                </li>
            </ol>
        </article>
        <div v-else-if="!taskId" class="run-detail">
            <h1>任务</h1>
            <p v-if="tasks.length === 0" class="step-text muted">
                还没有任务。需要生成文件或做多步操作时，智能体会把活派给 Codex。
            </p>
            <ul class="task-list">
                <li v-for="task in tasks" :key="task.id">
                    <button type="button" class="task-row" @click="emit('open', task.id)">
                        <span class="status" :data-status="task.status">{{
                            TASK_STATUS_LABELS[task.status]
                        }}</span>
                        <span class="task-row-main">
                            <span class="task-row-title">{{ task.title }}</span>
                            <span class="task-row-config"
                                >{{ task.runner
                                }}<template v-if="task.config">
                                    · {{ describeConfig(task.config) }}</template
                                ></span
                            >
                        </span>
                        <span class="task-row-time">{{ formatTime(task.updatedAt) }}</span>
                    </button>
                </li>
            </ul>
        </div>
    </section>
</template>
