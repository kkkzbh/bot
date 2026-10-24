<script setup lang="ts">
/**
 * 活动页：一件事从对方开口到办完的全过程。要看哪个活动由侧栏的最近活动决定。
 *
 * 一个活动可能有好几次运行：对方的消息开始第一次；派出的任务每结束一轮，通知唤醒外循环
 * 再运行一次，检查交付物后发给对方。页面按时间排开每次运行（各自的状态、用量和步骤），
 * 运行之间是任务节点：哪一轮、结果如何，点击打开任务页。任务的通知在别的活动里处理、或者
 * 这里处理的是别的活动派出的任务时，节点上给出那个活动的链接。
 */
import { computed, nextTick, ref, watch } from 'vue';
import {
    ACTIVITY_STATUS_LABELS,
    activityHref,
    api,
    describeTurn,
    firstLine,
    formatDuration,
    formatTime,
    RUN_STATUS_LABELS,
    type ActivityDetail,
    type ActivityLink,
    type ActivityRun,
    type ActivityTaskTurn,
    type RunRecord,
    type TaskItemRecord,
    type TaskRecord,
} from './api';
import RunStep from './RunStep.vue';
import TaskChip from './TaskChip.vue';

/**
 * - `activityId`：要显示的活动编号，也可以是活动里任意一次运行的编号。
 * - `runUpdates`：父组件收到的运行变化，按到达顺序追加；属于这个活动的运行有变化时重新加载。
 * - `taskUpdates`：父组件收到的任务变化，按到达顺序追加；这个活动的任务状态变化时重新
 *   加载，有新进展时更新进行中的任务节点。
 */
const props = defineProps<{
    activityId: string;
    runUpdates: RunRecord[];
    taskUpdates: { task: TaskRecord; item: TaskItemRecord | null }[];
}>();

/** 时间线上的一项：一次运行，或任务的一轮。 */
type Entry =
    | { readonly kind: 'run'; readonly key: string; readonly run: ActivityRun }
    | { readonly kind: 'turn'; readonly key: string; readonly turn: ActivityTaskTurn };

/** 活动详情；未加载时为 null。 */
const detail = ref<ActivityDetail | null>(null);
/** 加载失败的说明；没有错误时为空字符串。 */
const error = ref('');
/** 页面的滚动容器，换一个活动时回到顶部。 */
const page = ref<HTMLElement | null>(null);
/** 进行中的任务最近一条进展，键是任务编号。 */
const latestItems = ref(new Map<string, TaskItemRecord>());

/** 活动编号，加载后以服务返回的为准（传进来的可能是某次运行的编号）。 */
const currentId = computed(() => detail.value?.summary.id ?? props.activityId);

/**
 * 时间线：运行按开始时间排，任务的一轮按结束时间排在处理它的运行之前；进行中的一轮排在最后。
 */
const timeline = computed<Entry[]>(() => {
    if (!detail.value) {
        return [];
    }
    const timed: { at: number; order: number; entry: Entry }[] = [
        ...detail.value.runs.map((run) => ({
            at: run.run.startedAt,
            order: 1,
            entry: { kind: 'run' as const, key: `r:${run.run.id}`, run },
        })),
        ...detail.value.turns.map((turn) => ({
            at: turn.turn.endedAt ?? Number.POSITIVE_INFINITY,
            order: 0,
            entry: {
                kind: 'turn' as const,
                key: `t:${turn.task.id}:${turn.turn.seq}`,
                turn,
            },
        })),
    ];
    return timed
        .sort((left, right) => left.at - right.at || left.order - right.order)
        .map((item) => item.entry);
});

/** 活动里提到的任务，键是任务编号，交给步骤显示任务条。 */
const tasks = computed(() => {
    const map = new Map<string, TaskRecord>();
    for (const turn of detail.value?.turns ?? []) {
        map.set(turn.task.id, turn.task);
    }
    return map;
});

/** 活动的显示状态：最后一次运行留下了没发出的文字时标为未发出。 */
const summaryStatus = computed(() => {
    const summary = detail.value?.summary;
    if (!summary) {
        return { key: 'running', label: '' };
    }
    return summary.unsent
        ? { key: 'unsent', label: '未发出' }
        : { key: summary.status, label: ACTIVITY_STATUS_LABELS[summary.status] };
});

/**
 * 加载一个活动的详情。
 *
 * @param id - 活动编号。
 * @param fromTop - 加载后是否滚回顶部；换了一个活动时为 true，同一个活动刷新时为 false。
 */
async function load(id: string, fromTop: boolean): Promise<void> {
    try {
        const next = await api.activity(id);
        if (id !== props.activityId) {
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
 * 一次运行的显示状态：正常结束但最后的文字没有经过 `send`、对方什么也没收到时，标为未发出。
 *
 * @param run - 运行。
 * @returns `key` 用于样式，`label` 是显示文本。
 */
function runStatus(run: RunRecord): { key: string; label: string } {
    if (run.status === 'completed' && run.finalText) {
        return { key: 'unsent', label: '未发出' };
    }
    return { key: run.status, label: RUN_STATUS_LABELS[run.status] };
}

/**
 * 一次运行的标题：第一次是对方的消息，之后按触发它的事件说明为什么又运行了一次。
 *
 * @param run - 活动里的一次运行。
 * @param index - 在活动里是第几次，从 0 开始。
 * @returns 标题。
 */
function runTitle(run: ActivityRun, index: number): string {
    const trigger = run.trigger;
    if (trigger?.source === 'task' && trigger.task) {
        const task = tasks.value.get(trigger.task.taskId);
        const name = task ? `「${task.title}」` : trigger.task.taskId;
        return `任务${name}第 ${trigger.task.turn} 轮结束后，检查结果`;
    }
    if (index === 0) {
        return '收到消息';
    }
    return `收到消息：${firstLine(trigger?.text ?? null)}`;
}

/**
 * 活动标题的显示文本。
 *
 * @param link - 活动链接。
 * @returns 第一行；没有触发消息时为 `另一个活动`。
 */
function linkTitle(link: ActivityLink): string {
    return firstLine(link.title) || '另一个活动';
}

/**
 * 一轮还在进行时的说明：已用时长和最近一条进展。
 *
 * @param turn - 进行中的一轮。
 * @returns 例如 `已用 1 分 12 秒 · 命令：python make_doc.py`。
 */
function runningNote(turn: ActivityTaskTurn): string {
    const parts = [`已用 ${formatDuration(Date.now() - turn.turn.startedAt)}`];
    const item = latestItems.value.get(turn.task.id);
    if (item && item.turnSeq === turn.turn.seq) {
        parts.push(firstLine(item.text).slice(0, 120));
    }
    return parts.join(' · ');
}

watch(
    () => props.activityId,
    (id) => {
        detail.value = null;
        latestItems.value = new Map();
        void load(id, true);
    },
    { immediate: true },
);

// 属于这个活动的运行开始或结束时刷新详情，保持滚动位置。
watch(
    () => props.runUpdates.length,
    () => {
        const run = props.runUpdates.at(-1);
        if (run && (run.activityId === currentId.value || run.id === props.activityId)) {
            void load(props.activityId, false);
        }
    },
);

// 这个活动的任务：状态变化时刷新详情；有新进展时只更新进行中的节点。
watch(
    () => props.taskUpdates.length,
    () => {
        const update = props.taskUpdates.at(-1);
        const current = detail.value;
        if (!update || !current) {
            return;
        }
        const related =
            tasks.value.has(update.task.id) ||
            current.runs.some((run) => run.run.id === update.task.createdByRunId);
        if (!related) {
            return;
        }
        if (update.item) {
            latestItems.value = new Map(latestItems.value).set(update.task.id, update.item);
        } else {
            void load(props.activityId, false);
        }
    },
);
</script>

<template>
    <section ref="page" class="activity">
        <p v-if="error" class="error">{{ error }}</p>
        <article v-if="detail" :key="detail.summary.id" class="run-detail">
            <header>
                <h1>{{ firstLine(detail.summary.title) || '活动详情' }}</h1>
                <dl>
                    <div>
                        <dt>状态</dt>
                        <dd>
                            <span class="status" :data-status="summaryStatus.key">{{
                                summaryStatus.label
                            }}</span>
                        </dd>
                    </div>
                    <div>
                        <dt>开始</dt>
                        <dd>{{ formatTime(detail.summary.startedAt) }}</dd>
                    </div>
                    <div v-if="detail.summary.endedAt && detail.summary.status !== 'waiting'">
                        <dt>共用时</dt>
                        <dd>
                            {{ formatDuration(detail.summary.endedAt - detail.summary.startedAt) }}
                        </dd>
                    </div>
                    <div v-if="detail.summary.runs > 1">
                        <dt>运行</dt>
                        <dd>{{ detail.summary.runs }} 次</dd>
                    </div>
                    <div>
                        <dt>Tokens</dt>
                        <dd>
                            输入 {{ detail.summary.tokensIn }}，输出 {{ detail.summary.tokensOut }}
                        </dd>
                    </div>
                </dl>
            </header>
            <template v-for="entry in timeline" :key="entry.key">
                <section v-if="entry.kind === 'run'" class="activity-run">
                    <div class="activity-run-head">
                        <h2>{{ runTitle(entry.run, detail.runs.indexOf(entry.run)) }}</h2>
                        <span class="status" :data-status="runStatus(entry.run.run).key">{{
                            runStatus(entry.run.run).label
                        }}</span>
                    </div>
                    <p class="activity-run-meta">
                        {{ formatTime(entry.run.run.startedAt) }}
                        <template v-if="entry.run.run.endedAt">
                            · {{ formatDuration(entry.run.run.endedAt - entry.run.run.startedAt) }}
                        </template>
                        · {{ entry.run.run.model }} · 输入 {{ entry.run.run.tokensIn }}，输出
                        {{ entry.run.run.tokensOut }} tokens
                    </p>
                    <p v-if="entry.run.run.error" class="error">
                        {{ entry.run.run.error.message }}
                        <template v-if="entry.run.run.error.status"
                            >（HTTP {{ entry.run.run.error.status
                            }}<template v-if="entry.run.run.error.providerCode"
                                >，{{ entry.run.run.error.providerCode }}</template
                            >）</template
                        >
                    </p>
                    <ol class="steps">
                        <RunStep
                            v-for="step in entry.run.steps"
                            :key="step.seq"
                            :step="step"
                            :context="entry.run.context"
                            :tasks="tasks"
                        />
                    </ol>
                    <section v-if="entry.run.run.finalText" class="final-text">
                        <h3>没有经过 send 的文字，对方没有收到</h3>
                        <p>{{ entry.run.run.finalText }}</p>
                    </section>
                </section>
                <div v-else class="activity-turn" :data-status="entry.turn.turn.status">
                    <TaskChip
                        :task-id="entry.turn.task.id"
                        :task="entry.turn.task"
                        :label="describeTurn(entry.turn.turn).label"
                        :detail="
                            entry.turn.turn.status === 'running'
                                ? runningNote(entry.turn)
                                : describeTurn(entry.turn.turn).detail
                        "
                        hide-status
                    />
                    <a
                        v-if="
                            entry.turn.startedIn &&
                            entry.turn.startedIn.activityId !== detail.summary.id
                        "
                        class="activity-turn-link"
                        :href="activityHref(entry.turn.startedIn.activityId)"
                    >
                        由「{{ linkTitle(entry.turn.startedIn) }}」发起
                    </a>
                    <a
                        v-if="
                            entry.turn.handledBy &&
                            entry.turn.handledBy.activityId !== detail.summary.id
                        "
                        class="activity-turn-link"
                        :href="activityHref(entry.turn.handledBy.activityId)"
                    >
                        在「{{ linkTitle(entry.turn.handledBy) }}」里处理
                    </a>
                </div>
            </template>
        </article>
    </section>
</template>
