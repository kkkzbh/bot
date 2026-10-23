<script setup lang="ts">
/**
 * 根组件：左侧边栏（对话和任务入口、最近活动、今日用量和连接状态）加对话页、活动页和任务页。
 *
 * 在侧栏点一条最近活动就打开这次运行的活动页，地址栏 hash 记下运行编号，刷新和前进后退
 * 都能回到同一次运行；任务页同样用 hash 记下任务编号。宽屏上侧栏可以完全收起，只在页面左上角留一个展开按钮，收起状态
 * 记在本机；窄屏上侧栏默认隐藏，点菜单按钮从左侧滑出。
 *
 * 持有对话、进行中的运行和服务状态，通过实时推送保持更新；每次连上推送都重新拉取一遍，
 * 补上断线期间错过的变化。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { ListChecks, MessageCircle, PanelLeft } from '@lucide/vue';
import ActivityView from './ActivityView.vue';
import ChatView from './ChatView.vue';
import TasksView from './TasksView.vue';
import {
    api,
    formatTokens,
    subscribe,
    type ConversationItem,
    type RunRecord,
    type RunSummary,
    type Status,
    type TaskItemRecord,
    type TaskRecord,
} from './api';

/**
 * 从地址栏 hash 读出要看的运行。
 *
 * @returns `#activity/<运行编号>` 时为运行编号；其他 hash 是对话页，返回 null。
 */
function runFromHash(): string | null {
    const match = /^#activity\/(.+)$/.exec(location.hash);
    return match ? decodeURIComponent(match[1]!) : null;
}

/**
 * 从地址栏 hash 读出是否在任务页、看哪个任务。
 *
 * @returns `#tasks` 时为 `{ open: true, id: null }`；`#tasks/<编号>` 时带上任务编号；其他
 *   hash 时 `open` 为 false。
 */
function taskFromHash(): { open: boolean; id: string | null } {
    const match = /^#tasks(?:\/(.+))?$/.exec(location.hash);
    return match
        ? { open: true, id: match[1] ? decodeURIComponent(match[1]) : null }
        : { open: false, id: null };
}

/** 活动页显示的运行编号；为 null 时不在活动页。 */
const activeRun = ref<string | null>(runFromHash());
/** 是否在任务页，以及看的是哪个任务。 */
const taskRoute = ref(taskFromHash());
/** 地址栏 hash 变化时同步当前页面，支持浏览器前进后退和直接改地址。 */
const onHashChange = () => {
    activeRun.value = runFromHash();
    taskRoute.value = taskFromHash();
};
/** 收到的任务变化，按到达顺序追加，交给任务页。 */
const taskUpdates = ref<{ task: TaskRecord; item: TaskItemRecord | null }[]>([]);
/** 当前页面：对话、活动或任务。 */
const page = computed(() =>
    taskRoute.value.open ? 'tasks' : activeRun.value ? 'activity' : 'chat',
);
/** 对话项，按到达顺序排列。 */
const items = ref<ConversationItem[]>([]);
/** 收到的运行变化，按到达顺序追加，交给活动页刷新详情。 */
const runUpdates = ref<RunRecord[]>([]);
/** 进行中的运行编号；不为空时对话页显示"正在处理"。 */
const runningRuns = ref(new Set<string>());
/** 服务状态；加载前为 null。 */
const status = ref<Status | null>(null);
/** 实时推送是否连着。 */
const connected = ref(true);
/** 加载失败的说明；没有错误时为空字符串。 */
const loadError = ref('');
/** 侧栏的最近活动，最新的在前，按页向更早加载。 */
const recentRuns = ref<RunSummary[]>([]);
/** 是否可能还有更早的运行可以加载。 */
const hasMoreRuns = ref(false);

/** 侧栏收起状态在本机存储里的键。 */
const COLLAPSED_KEY = 'qqbot-agent:sidebar-collapsed';
/** 窄屏的媒体查询，和样式里的断点一致。 */
const narrowQuery = window.matchMedia('(max-width: 767px)');
/** 是否是窄屏。 */
const narrow = ref(narrowQuery.matches);
/** 宽屏上侧栏是否完全收起。 */
const collapsed = ref(readCollapsed());
/** 窄屏上侧栏是否滑出。 */
const drawerOpen = ref(false);

/** 屏幕宽度跨过断点时更新窄屏状态，并收回滑出的侧栏。 */
const onNarrowChange = () => {
    narrow.value = narrowQuery.matches;
    drawerOpen.value = false;
};

/** 今天已用的 tokens；加载前为 0。 */
const usedTokens = computed(() => {
    return status.value ? status.value.usageToday.tokensIn + status.value.usageToday.tokensOut : 0;
});

/** 侧栏的今日用量，例如 `12.6k / 2M`。 */
const usage = computed(() => {
    if (!status.value) {
        return '';
    }
    return `${formatTokens(usedTokens.value)} / ${formatTokens(status.value.limits.dailyTokenLimit)}`;
});

/** 用量圆环的周长，圆环半径为 8。 */
const RING_LENGTH = 2 * Math.PI * 8;

/** 今日用量占上限的比例，0 到 1。 */
const usageRatio = computed(() => {
    const limit = status.value?.limits.dailyTokenLimit ?? 0;
    return limit > 0 ? Math.min(usedTokens.value / limit, 1) : 0;
});

/**
 * 读取本机记住的侧栏收起状态。
 *
 * @returns 记住的是收起时为 true；没有记录或存储不可用时为 false。
 */
function readCollapsed(): boolean {
    try {
        return localStorage.getItem(COLLAPSED_KEY) === '1';
    } catch {
        return false;
    }
}

/** 窄屏上滑出或收回侧栏，宽屏上展开或收起侧栏并记住。 */
function toggleSidebar(): void {
    if (narrow.value) {
        drawerOpen.value = !drawerOpen.value;
        return;
    }
    collapsed.value = !collapsed.value;
    try {
        localStorage.setItem(COLLAPSED_KEY, collapsed.value ? '1' : '0');
    } catch {
        // 存储不可用时只在本次打开期间生效。
    }
}

/**
 * 对话项的唯一键，事件和发送记录分开编号。
 *
 * @param item - 对话项。
 * @returns 例如 `e:<事件编号>` 或 `o:<发送记录编号>`。
 */
function itemKey(item: ConversationItem): string {
    return item.type === 'event' ? `e:${item.event.id}` : `o:${item.outbound.id}`;
}

/**
 * 插入或替换一个对话项：已经存在就替换（例如已读、送达状态变化），否则追加到末尾。
 *
 * 发送接口的响应和实时推送走两条连接，到达先后不确定，所以已有的状态比收到的更新时
 * 保留已有的，不会把已读改回未读、把已送达改回未送达。
 *
 * @param item - 对话项。
 */
function upsertItem(item: ConversationItem): void {
    const key = itemKey(item);
    const index = items.value.findIndex((existing) => itemKey(existing) === key);
    if (index < 0) {
        items.value.push(item);
        return;
    }
    if (!isOlder(item, items.value[index]!)) {
        items.value.splice(index, 1, item);
    }
}

/**
 * 判断收到的对话项是否比已有的旧。
 *
 * @param incoming - 收到的对话项。
 * @param existing - 页面上已有的同一项。
 * @returns 收到的是未读而已有的已读，或收到的未送达而已有的已送达时为 true。
 */
function isOlder(incoming: ConversationItem, existing: ConversationItem): boolean {
    if (incoming.type === 'event' && existing.type === 'event') {
        return incoming.event.claimedAt === null && existing.event.claimedAt !== null;
    }
    if (incoming.type === 'outbound' && existing.type === 'outbound') {
        return incoming.outbound.status === 'intent' && existing.outbound.status === 'delivered';
    }
    return false;
}

/**
 * 根据运行状态更新进行中的运行集合。
 *
 * @param run - 开始或结束的运行。
 */
function trackRun(run: RunRecord): void {
    const running = new Set(runningRuns.value);
    if (run.status === 'running') {
        running.add(run.id);
    } else {
        running.delete(run.id);
    }
    runningRuns.value = running;
}

/** 重新拉取对话、进行中的运行和服务状态；失败时在顶部显示原因。 */
async function resync(): Promise<void> {
    try {
        const [conversation, runs, nextStatus] = await Promise.all([
            api.conversation(),
            api.runs(),
            api.status(),
        ]);
        items.value = conversation.items;
        recentRuns.value = runs.runs;
        hasMoreRuns.value = runs.runs.length === 50;
        runningRuns.value = new Set(
            runs.runs.filter((run) => run.status === 'running').map((run) => run.id),
        );
        status.value = nextStatus;
        loadError.value = '';
    } catch (error) {
        loadError.value = (error as Error).message;
    }
}

/**
 * 用运行变化更新侧栏的最近活动：已有就合并；没有就拉取第一页，把还没有的几条（带上触发
 * 消息）插到最前面，已经加载的更早记录保留不动。
 *
 * @param run - 开始或结束的运行。
 */
function mergeRecent(run: RunRecord): void {
    const index = recentRuns.value.findIndex((existing) => existing.id === run.id);
    if (index >= 0) {
        recentRuns.value.splice(index, 1, { ...recentRuns.value[index]!, ...run });
        return;
    }
    void api
        .runs()
        .then((page) => {
            const known = new Set(recentRuns.value.map((existing) => existing.id));
            const added = page.runs.filter((candidate) => !known.has(candidate.id));
            recentRuns.value = [...added, ...recentRuns.value];
        })
        .catch(() => {});
}

/** 在最近活动末尾加载更早的一页；失败时在顶部显示原因。 */
async function loadMoreRuns(): Promise<void> {
    const last = recentRuns.value.at(-1);
    if (!last) {
        return;
    }
    try {
        const page = await api.runs(last.id);
        recentRuns.value = [...recentRuns.value, ...page.runs];
        hasMoreRuns.value = page.runs.length === 50;
    } catch (error) {
        loadError.value = (error as Error).message;
    }
}

/**
 * 打开对话页或某次运行的活动页，记进地址栏 hash 和浏览器历史，窄屏上同时收回侧栏。
 *
 * @param runId - 运行编号；为 null 时打开对话页。
 */
function show(runId: string | null): void {
    activeRun.value = runId;
    taskRoute.value = { open: false, id: null };
    drawerOpen.value = false;
    location.hash = runId ? `activity/${encodeURIComponent(runId)}` : '';
}

/**
 * 打开任务页，记进地址栏 hash，窄屏上同时收回侧栏。
 *
 * @param taskId - 任务编号；为 null 时打开任务列表。
 */
function showTasks(taskId: string | null): void {
    activeRun.value = null;
    taskRoute.value = { open: true, id: taskId };
    drawerOpen.value = false;
    location.hash = taskId ? `tasks/${encodeURIComponent(taskId)}` : 'tasks';
}

/** 取消实时推送订阅；组件卸载时调用。 */
let unsubscribe: (() => void) | null = null;

onMounted(() => {
    window.addEventListener('hashchange', onHashChange);
    narrowQuery.addEventListener('change', onNarrowChange);
    unsubscribe = subscribe(
        (update) => {
            if (update.type === 'run') {
                trackRun(update.run);
                mergeRecent(update.run);
                runUpdates.value = [...runUpdates.value, update.run];
                if (update.run.status !== 'running') {
                    void api
                        .status()
                        .then((next) => {
                            status.value = next;
                        })
                        .catch(() => {});
                }
            } else if (update.type === 'task') {
                taskUpdates.value = [
                    ...taskUpdates.value,
                    { task: update.task, item: update.item },
                ];
            } else {
                upsertItem(update.item);
            }
        },
        () => {
            connected.value = true;
            void resync();
        },
        () => {
            connected.value = false;
        },
    );
});

onBeforeUnmount(() => {
    window.removeEventListener('hashchange', onHashChange);
    narrowQuery.removeEventListener('change', onNarrowChange);
    unsubscribe?.();
});
</script>

<template>
    <div class="shell" :class="{ collapsed: collapsed && !narrow }">
        <aside
            class="sidebar"
            :class="{ open: drawerOpen }"
            :inert="narrow ? !drawerOpen : collapsed"
        >
            <div class="sidebar-inner">
                <div class="sidebar-head">
                    <button
                        type="button"
                        class="icon-button"
                        title="收起侧栏"
                        aria-label="收起侧栏"
                        @click="toggleSidebar"
                    >
                        <PanelLeft :size="18" :stroke-width="1.75" />
                    </button>
                    <span class="brand">常驻智能体</span>
                </div>
                <nav class="nav" aria-label="页面">
                    <button
                        type="button"
                        class="nav-item"
                        :class="{ active: page === 'chat' }"
                        @click="show(null)"
                    >
                        <MessageCircle :size="18" :stroke-width="1.75" />
                        <span>对话</span>
                    </button>
                    <button
                        type="button"
                        class="nav-item"
                        :class="{ active: page === 'tasks' }"
                        @click="showTasks(null)"
                    >
                        <ListChecks :size="18" :stroke-width="1.75" />
                        <span>任务</span>
                    </button>
                </nav>
                <section v-if="recentRuns.length > 0" class="recents" aria-label="最近活动">
                    <h2>最近活动</h2>
                    <button
                        v-for="run in recentRuns"
                        :key="run.id"
                        type="button"
                        class="recent"
                        :class="{ active: page === 'activity' && run.id === activeRun }"
                        :title="run.triggerText ?? '没有触发消息'"
                        @click="show(run.id)"
                    >
                        <span class="recent-mark" :data-status="run.status" />
                        <span class="recent-text">{{ run.triggerText ?? '没有触发消息' }}</span>
                    </button>
                    <button
                        v-if="hasMoreRuns"
                        type="button"
                        class="recent more"
                        @click="loadMoreRuns"
                    >
                        加载更早的记录
                    </button>
                </section>
                <div class="sidebar-foot" :title="usage ? `今日用量 ${usage} tokens` : ''">
                    <svg v-if="status" class="usage-ring" viewBox="0 0 20 20" aria-hidden="true">
                        <circle cx="10" cy="10" r="8" />
                        <circle
                            cx="10"
                            cy="10"
                            r="8"
                            class="usage-value"
                            :stroke-dasharray="`${usageRatio * RING_LENGTH} ${RING_LENGTH}`"
                        />
                    </svg>
                    <div v-if="usage" class="usage">
                        <span class="usage-title">今日用量</span>
                        <span class="usage-value-text">{{ usage }} tokens</span>
                    </div>
                    <span
                        class="connection"
                        :class="{ offline: !connected }"
                        :title="connected ? '已连接' : '连接已断开，正在重连'"
                        :aria-label="connected ? '已连接' : '连接已断开，正在重连'"
                    />
                </div>
            </div>
        </aside>
        <Transition name="scrim">
            <div v-if="drawerOpen" class="scrim" @click="drawerOpen = false" />
        </Transition>
        <main class="main">
            <Transition name="toggle">
                <button
                    v-if="collapsed && !narrow"
                    type="button"
                    class="icon-button floating-toggle"
                    title="展开侧栏"
                    aria-label="展开侧栏"
                    @click="toggleSidebar"
                >
                    <PanelLeft :size="18" :stroke-width="1.75" />
                </button>
            </Transition>
            <header class="mobile-bar">
                <button
                    type="button"
                    class="icon-button"
                    aria-label="打开侧栏"
                    @click="toggleSidebar"
                >
                    <PanelLeft :size="18" :stroke-width="1.75" />
                </button>
                <span>{{ page === 'tasks' ? '任务' : page === 'activity' ? '活动' : '对话' }}</span>
                <span
                    class="connection"
                    :class="{ offline: !connected }"
                    :title="connected ? '已连接' : '连接已断开，正在重连'"
                />
            </header>
            <p v-if="loadError" class="banner">{{ loadError }}</p>
            <ChatView
                v-show="page === 'chat'"
                :items="items"
                :running="runningRuns.size > 0"
                :model="status?.model ?? ''"
                @sent="upsertItem"
            />
            <ActivityView
                v-if="page === 'activity' && activeRun"
                :run-id="activeRun"
                :updates="runUpdates"
            />
            <TasksView
                v-if="page === 'tasks'"
                :task-id="taskRoute.id"
                :updates="taskUpdates"
                @open="showTasks"
            />
        </main>
    </div>
</template>
