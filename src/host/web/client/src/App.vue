<script setup lang="ts">
/**
 * 根组件：左侧边栏（页面导航、连接状态和今日用量）加对话页、活动页。
 *
 * 宽屏上侧栏可以收起成只有图标的窄栏，收起状态记在本机；窄屏上侧栏默认隐藏，点菜单按钮
 * 从左侧滑出。
 *
 * 持有对话、进行中的运行和服务状态，通过实时推送保持更新；每次连上推送都重新拉取一遍，
 * 补上断线期间错过的变化。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { Activity, MessageCircle, PanelLeft } from '@lucide/vue';
import ActivityView from './ActivityView.vue';
import ChatView from './ChatView.vue';
import SparkMark from './SparkMark.vue';
import {
    api,
    formatTokens,
    subscribe,
    type ConversationItem,
    type RunRecord,
    type Status,
} from './api';

/** 标签页：对话或活动。 */
type Tab = 'chat' | 'activity';

/** 根据地址栏的 hash 决定当前标签页，`#activity` 是活动页，其他都是对话页。 */
const tabFromHash = (): Tab => (location.hash === '#activity' ? 'activity' : 'chat');
/** 当前标签页。 */
const tab = ref<Tab>(tabFromHash());
/** 地址栏 hash 变化时同步标签页，支持浏览器前进后退和直接改地址。 */
const onHashChange = () => {
    tab.value = tabFromHash();
};
/** 对话项，按到达顺序排列。 */
const items = ref<ConversationItem[]>([]);
/** 收到的运行变化，按到达顺序追加，交给活动页更新列表。 */
const runUpdates = ref<RunRecord[]>([]);
/** 进行中的运行编号；不为空时对话页显示"正在处理"。 */
const runningRuns = ref(new Set<string>());
/** 服务状态；加载前为 null。 */
const status = ref<Status | null>(null);
/** 实时推送是否连着。 */
const connected = ref(true);
/** 加载失败的说明；没有错误时为空字符串。 */
const loadError = ref('');

/** 侧栏收起状态在本机存储里的键。 */
const COLLAPSED_KEY = 'qqbot-agent:sidebar-collapsed';
/** 窄屏的媒体查询，和样式里的断点一致。 */
const narrowQuery = window.matchMedia('(max-width: 767px)');
/** 是否是窄屏。 */
const narrow = ref(narrowQuery.matches);
/** 宽屏上侧栏是否收起成窄栏。 */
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
 * 切换标签页并更新地址栏 hash，不产生新的历史记录。
 *
 * @param next - 目标标签页。
 */
function selectTab(next: Tab): void {
    tab.value = next;
    drawerOpen.value = false;
    history.replaceState(null, '', next === 'activity' ? '#activity' : '#');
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
                runUpdates.value = [...runUpdates.value, update.run];
                if (update.run.status !== 'running') {
                    void api
                        .status()
                        .then((next) => {
                            status.value = next;
                        })
                        .catch(() => {});
                }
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
        <aside class="sidebar" :class="{ open: drawerOpen }">
            <div class="sidebar-head">
                <button
                    type="button"
                    class="icon-button"
                    :title="narrow || !collapsed ? '收起侧栏' : '展开侧栏'"
                    :aria-label="narrow || !collapsed ? '收起侧栏' : '展开侧栏'"
                    @click="toggleSidebar"
                >
                    <PanelLeft :size="18" />
                </button>
                <span class="brand"><SparkMark />常驻智能体</span>
            </div>
            <nav class="nav" aria-label="页面">
                <button
                    type="button"
                    class="nav-item"
                    :class="{ active: tab === 'chat' }"
                    title="对话"
                    @click="selectTab('chat')"
                >
                    <MessageCircle :size="18" />
                    <span>对话</span>
                </button>
                <button
                    type="button"
                    class="nav-item"
                    :class="{ active: tab === 'activity' }"
                    title="活动"
                    @click="selectTab('activity')"
                >
                    <Activity :size="18" />
                    <span>活动</span>
                </button>
            </nav>
            <div class="sidebar-foot">
                <p
                    class="connection"
                    :class="{ offline: !connected }"
                    :title="connected ? '已连接' : '连接已断开，正在重连'"
                >
                    <span class="dot" />
                    <span>{{ connected ? '已连接' : '正在重连' }}</span>
                </p>
                <div v-if="usage" class="usage" :title="`今日 ${usage} tokens`">
                    <div class="usage-label">
                        <span>今日用量</span>
                        <span>{{ usage }}</span>
                    </div>
                    <div class="usage-bar">
                        <span :style="{ width: `${usageRatio * 100}%` }" />
                    </div>
                </div>
            </div>
        </aside>
        <div v-if="drawerOpen" class="scrim" @click="drawerOpen = false" />
        <main class="main">
            <header class="mobile-bar">
                <button
                    type="button"
                    class="icon-button"
                    aria-label="打开侧栏"
                    @click="toggleSidebar"
                >
                    <PanelLeft :size="18" />
                </button>
                <span>{{ tab === 'chat' ? '对话' : '活动' }}</span>
                <span v-if="!connected" class="offline-dot" title="连接已断开，正在重连" />
            </header>
            <p v-if="loadError" class="banner">{{ loadError }}</p>
            <ChatView
                v-show="tab === 'chat'"
                :items="items"
                :running="runningRuns.size > 0"
                :model="status?.model ?? ''"
                @sent="upsertItem"
            />
            <ActivityView v-if="tab === 'activity'" :updates="runUpdates" />
        </main>
    </div>
</template>
