<script setup lang="ts">
/**
 * 根组件：顶栏（标签页、连接状态、模型和今日用量）加对话页、活动页。
 *
 * 持有对话、进行中的运行和服务状态，通过实时推送保持更新；每次连上推送都重新拉取一遍，
 * 补上断线期间错过的变化。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import ActivityView from './ActivityView.vue';
import ChatView from './ChatView.vue';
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

/** 顶栏的今日用量，例如 `今日 12.6k / 2M tokens`。 */
const usage = computed(() => {
    if (!status.value) {
        return '';
    }
    const used = status.value.usageToday.tokensIn + status.value.usageToday.tokensOut;
    return `今日 ${formatTokens(used)} / ${formatTokens(status.value.limits.dailyTokenLimit)} tokens`;
});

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
    history.replaceState(null, '', next === 'activity' ? '#activity' : '#');
}

/** 取消实时推送订阅；组件卸载时调用。 */
let unsubscribe: (() => void) | null = null;

onMounted(() => {
    window.addEventListener('hashchange', onHashChange);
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
    unsubscribe?.();
});
</script>

<template>
    <div class="shell">
        <header class="topbar">
            <nav class="tabs" aria-label="页面">
                <button
                    type="button"
                    :class="{ active: tab === 'chat' }"
                    @click="selectTab('chat')"
                >
                    对话
                </button>
                <button
                    type="button"
                    :class="{ active: tab === 'activity' }"
                    @click="selectTab('activity')"
                >
                    活动
                </button>
            </nav>
            <div class="meta">
                <span v-if="!connected" class="offline">连接已断开，正在重连</span>
                <span v-if="status" class="model">{{ status.model }}</span>
                <span v-if="usage">{{ usage }}</span>
            </div>
        </header>
        <p v-if="loadError" class="banner">{{ loadError }}</p>
        <main class="content">
            <ChatView
                v-show="tab === 'chat'"
                :items="items"
                :running="runningRuns.size > 0"
                @sent="upsertItem"
            />
            <ActivityView v-if="tab === 'activity'" :updates="runUpdates" />
        </main>
    </div>
</template>
