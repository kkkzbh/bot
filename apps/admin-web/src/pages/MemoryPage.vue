<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { RefreshCw, RotateCcw, Search, Sparkles, Trash2 } from '@lucide/vue';
import {
  consolidateMemory,
  deleteMemoryFact,
  deleteMemoryUser,
  getMemoryOverview,
  getMemoryUser,
  listMemoryUsers,
  retryMemorySegment,
  type MemoryOverviewResponse,
  type MemoryUserDetailResponse,
  type MemoryUserListResponse,
} from '@/api/memory';

type Fact = MemoryUserDetailResponse['facts'][number];

const overview = ref<MemoryOverviewResponse | null>(null);
const users = ref<MemoryUserListResponse['users']>([]);
const detail = ref<MemoryUserDetailResponse | null>(null);
const selected = ref('');
const query = ref('');
const showInvalid = ref(false);
const loadError = ref('');
const busy = ref('');

const SENSITIVITY: Record<Fact['sensitivity'], string> = { open: '公开', private: '私聊', sensitive: '敏感' };
const CATEGORY: Record<string, string> = { identity: '身份', preference: '偏好', fact: '事实', plan: '计划', relation: '关系', event: '经历' };
const INVALID: Record<string, string> = { superseded: '已更新', merged: '已合并', decay: '已淘汰', contradicted: '本人否认', user_request: '用户删除' };

const activeFacts = computed(() => detail.value?.facts.filter(fact => fact.invalidAt === null) ?? []);
const invalidFacts = computed(() => detail.value?.facts.filter(fact => fact.invalidAt !== null) ?? []);

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function conversationName(key: string): string {
  const [, , scope, id] = key.split(':');
  return scope === 'private' ? `私聊 ${id}` : `群 ${id}`;
}

function qq(userKey: string): string {
  return userKey.slice(userKey.indexOf(':') + 1);
}

function time(at: number | null): string {
  if (at === null) return '—';
  return new Date(at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function date(at: number): string {
  return new Date(at).toLocaleDateString('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric' });
}

async function loadOverview(): Promise<void> {
  try {
    overview.value = await getMemoryOverview();
    loadError.value = '';
  } catch (error) {
    loadError.value = message(error);
  }
}

async function loadUsers(): Promise<void> {
  try {
    users.value = (await listMemoryUsers(query.value.trim())).users;
  } catch (error) {
    ElMessage.error(`用户列表加载失败：${message(error)}`);
  }
}

async function select(userKey: string): Promise<void> {
  selected.value = userKey;
  showInvalid.value = false;
  try {
    detail.value = await getMemoryUser(userKey);
  } catch (error) {
    detail.value = null;
    ElMessage.error(`记忆加载失败：${message(error)}`);
  }
}

async function refresh(): Promise<void> {
  busy.value = 'refresh';
  await Promise.all([loadOverview(), loadUsers(), selected.value ? select(selected.value) : undefined]);
  busy.value = '';
}

async function consolidate(): Promise<void> {
  busy.value = 'consolidate';
  try {
    const result = await consolidateMemory();
    const summary = `整理了 ${result.users} 人：合并 ${result.merged} 条、淘汰 ${result.decayed} 条、重建画像 ${result.profiles} 个`;
    if (result.failures.length) ElMessage.warning(`${summary}；${result.failures.length} 项失败`);
    else ElMessage.success(summary);
    await refresh();
  } catch (error) {
    ElMessage.error(`整理失败：${message(error)}`);
  } finally {
    busy.value = '';
  }
}

async function retry(id: number): Promise<void> {
  busy.value = `retry-${id}`;
  try {
    await retryMemorySegment(id);
    ElMessage.success('已重新排队');
    await loadOverview();
  } catch (error) {
    ElMessage.error(`重试失败：${message(error)}`);
  } finally {
    busy.value = '';
  }
}

async function removeFact(fact: Fact): Promise<void> {
  try {
    await ElMessageBox.confirm(`删除“${fact.content}”？`, '删除记忆', { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' });
  } catch { return; }
  busy.value = `fact-${fact.id}`;
  try {
    await deleteMemoryFact(fact.id);
    await Promise.all([select(selected.value), loadUsers()]);
  } catch (error) {
    ElMessage.error(`删除失败：${message(error)}`);
  } finally {
    busy.value = '';
  }
}

async function removeUser(): Promise<void> {
  const target = detail.value;
  if (!target) return;
  try {
    await ElMessageBox.confirm(`删除 ${target.displayName || qq(target.userKey)} 的全部记忆、参与过的对话摘要和聊天原文？此操作无法恢复。`, '删除全部记忆', { type: 'warning', confirmButtonText: '全部删除', cancelButtonText: '取消' });
  } catch { return; }
  busy.value = 'user';
  try {
    const removed = await deleteMemoryUser(target.userKey);
    ElMessage.success(`已删除 ${removed.facts} 条记忆、${removed.episodes} 段摘要、${removed.messages} 条原文`);
    detail.value = null;
    selected.value = '';
    await Promise.all([loadUsers(), loadOverview()]);
  } catch (error) {
    ElMessage.error(`删除失败：${message(error)}`);
  } finally {
    busy.value = '';
  }
}

let searchTimer: ReturnType<typeof setTimeout> | undefined;
watch(query, () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => void loadUsers(), 250);
});

onMounted(() => void refresh());
</script>

<template>
  <div class="memory-page">
    <div v-if="loadError" class="load-error" role="alert">
      <span>记忆状态加载失败：{{ loadError }}</span>
      <el-button size="small" @click="refresh">重试</el-button>
    </div>

    <section v-if="overview" class="panel status">
      <div class="stats">
        <div><strong>{{ overview.totals.users }}</strong><span>用户</span></div>
        <div><strong>{{ overview.totals.activeFacts }}</strong><span>有效事实</span></div>
        <div><strong>{{ overview.totals.episodes }}</strong><span>对话摘要</span></div>
        <div><strong>{{ overview.totals.messages }}</strong><span>原文</span></div>
      </div>
      <div class="consolidation">
        <span>每 {{ overview.consolidation.intervalDays }} 天整理一次 · 上次 {{ time(overview.consolidation.lastRunAt) }} · 下次 {{ time(overview.consolidation.nextRunAt) }}</span>
        <el-button size="small" :loading="busy === 'consolidate' || overview.consolidation.running" @click="consolidate"><Sparkles :size="14" />立即整理</el-button>
        <el-button size="small" text :loading="busy === 'refresh'" aria-label="刷新" @click="refresh"><RefreshCw :size="14" /></el-button>
      </div>
      <p v-if="overview.consolidation.lastResult?.failures.length" class="warn-line">
        上次整理有 {{ overview.consolidation.lastResult.failures.length }} 项失败：{{ overview.consolidation.lastResult.failures[0]?.message }}
      </p>

      <table class="conversations">
        <thead><tr><th>会话</th><th>整理</th><th>原文</th><th>当前片段</th><th>今日整理</th></tr></thead>
        <tbody>
          <tr v-for="item in overview.conversations" :key="item.conversationKey">
            <td>{{ conversationName(item.conversationKey) }}</td>
            <td><span class="tag" :class="{ on: item.enabled }">{{ item.enabled ? '开启' : '只记原文' }}</span></td>
            <td>{{ item.messages }}</td>
            <td>
              <template v-if="item.windowTokens">
                <el-progress :percentage="Math.min(100, Math.round(item.openTokens / item.windowTokens * 100))" :stroke-width="6" :show-text="false" />
                <small>{{ item.openTokens }} / {{ item.windowTokens }}</small>
              </template>
              <span v-else class="muted">—</span>
            </td>
            <td>{{ item.enabled ? item.doneToday : '—' }}</td>
          </tr>
        </tbody>
      </table>

      <div v-if="overview.failedSegments.length" class="failures">
        <h3>整理失败</h3>
        <div v-for="segment in overview.failedSegments" :key="segment.id" class="failure">
          <span>{{ conversationName(segment.conversationKey) }} · {{ time(segment.closedAt) }}</span>
          <span class="error-text">{{ segment.lastError?.stage }}：{{ segment.lastError?.message }}</span>
          <el-button size="small" :loading="busy === `retry-${segment.id}`" @click="retry(segment.id)"><RotateCcw :size="14" />重试</el-button>
        </div>
      </div>
    </section>

    <section class="people">
      <aside class="panel user-list">
        <label class="search"><Search :size="15" /><input v-model="query" placeholder="QQ 号或昵称" aria-label="搜索用户" /></label>
        <button
          v-for="user in users"
          :key="user.userKey"
          type="button"
          class="user"
          :class="{ active: user.userKey === selected }"
          :aria-current="user.userKey === selected ? 'true' : undefined"
          @click="select(user.userKey)"
        >
          <strong>{{ user.displayName || qq(user.userKey) }}</strong>
          <small>{{ qq(user.userKey) }} · {{ user.activeFacts }} 条</small>
        </button>
        <p v-if="!users.length" class="muted empty">还没有记忆</p>
      </aside>

      <article v-if="detail" class="panel user-detail">
        <header>
          <div>
            <h2>{{ detail.displayName || qq(detail.userKey) }}</h2>
            <small>{{ qq(detail.userKey) }} · 私聊内容在群里{{ detail.privateOpen ? '可用' : '不用' }}</small>
          </div>
          <el-button type="danger" plain size="small" :loading="busy === 'user'" @click="removeUser"><Trash2 :size="14" />删除全部记忆</el-button>
        </header>
        <p v-if="detail.profile" class="profile">{{ detail.profile }}</p>
        <p v-else-if="detail.profileDirty" class="profile muted">画像将在下次整理时生成</p>

        <h3>事实</h3>
        <ul class="facts">
          <li v-for="fact in activeFacts" :key="fact.id">
            <span class="fact-text">{{ fact.content }}</span>
            <span class="tag" :class="fact.sensitivity">{{ SENSITIVITY[fact.sensitivity] }}</span>
            <small>{{ CATEGORY[fact.category] ?? fact.category }} · {{ date(fact.validFrom) }}</small>
            <button type="button" class="icon" :aria-label="`删除 ${fact.content}`" :disabled="busy === `fact-${fact.id}`" @click="removeFact(fact)"><Trash2 :size="14" /></button>
          </li>
          <li v-if="!activeFacts.length" class="muted">没有有效事实</li>
        </ul>
        <button v-if="invalidFacts.length" type="button" class="link" @click="showInvalid = !showInvalid">
          {{ showInvalid ? '收起' : `显示 ${invalidFacts.length} 条已失效` }}
        </button>
        <ul v-if="showInvalid" class="facts invalid">
          <li v-for="fact in invalidFacts" :key="fact.id">
            <span class="fact-text">{{ fact.content }}</span>
            <small>{{ INVALID[fact.invalidReason ?? ''] ?? fact.invalidReason }} · {{ date(fact.invalidAt!) }}</small>
          </li>
        </ul>

        <template v-if="detail.episodes.length">
          <h3>参与过的对话</h3>
          <ul class="episodes">
            <li v-for="episode in detail.episodes" :key="episode.id">
              <small>{{ conversationName(episode.conversationKey) }} · {{ date(episode.endAt) }}<span v-if="episode.sensitivity !== 'open'" class="tag" :class="episode.sensitivity">{{ SENSITIVITY[episode.sensitivity] }}</span></small>
              <p>{{ episode.summary }}</p>
            </li>
          </ul>
        </template>
      </article>
      <article v-else class="panel user-detail placeholder muted">选择一位用户查看记忆</article>
    </section>
  </div>
</template>

<style scoped>
.memory-page { display: grid; gap: 16px; max-width: 1280px; }
.panel { padding: 18px 20px; border-radius: 16px; background: var(--surface); border: 1px solid var(--line); box-shadow: var(--qq-shadow-sm); }
.muted { color: var(--muted); }
.load-error { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 14px; border-radius: 12px; color: var(--danger); background: var(--qq-danger-soft); font-size: 13px; }

.status { display: grid; gap: 14px; }
.stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.stats div { display: grid; gap: 2px; }
.stats strong { font-size: 22px; font-weight: 750; color: var(--ink); }
.stats span { font-size: 12px; color: var(--muted); }
.consolidation { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: 13px; color: var(--muted); }
.consolidation > span { flex: 1; min-width: 220px; }
.consolidation .el-button { display: inline-flex; gap: 5px; }
.consolidation :deep(.el-button + .el-button) { margin-left: 0; }
.warn-line { margin: 0; font-size: 12px; color: var(--warning); }

.conversations { width: 100%; border-collapse: collapse; font-size: 13px; }
.conversations th { text-align: left; font-weight: 600; color: var(--muted); font-size: 12px; padding: 6px 8px; border-bottom: 1px solid var(--line); }
.conversations td { padding: 8px; border-bottom: 1px solid var(--line); vertical-align: middle; text-align: left; }
.conversations tr:last-child td { border-bottom: 0; }
.conversations td small { font-size: 11px; color: var(--muted); }
.conversations .el-progress { width: 140px; }

.tag { display: inline-block; padding: 1px 8px; margin-left: 6px; border-radius: 999px; font-size: 11px; color: var(--muted); background: var(--qq-surface-2); border: 1px solid var(--line); white-space: nowrap; }
td > .tag { margin-left: 0; }
.tag.on, .tag.open { color: var(--k-color-success); background: var(--qq-ok-soft); border-color: transparent; }
.tag.private { color: var(--accent); background: var(--accent-soft); border-color: transparent; }
.tag.sensitive { color: var(--danger); background: var(--qq-danger-soft); border-color: transparent; }

.failures h3, .user-detail h3 { margin: 4px 0 0; font-size: 13px; font-weight: 650; color: var(--ink); }
.failure { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 8px 0; font-size: 13px; border-top: 1px solid var(--line); }
.failure .error-text { flex: 1; min-width: 200px; color: var(--danger); word-break: break-all; }
.failure .el-button { display: inline-flex; gap: 5px; }

.people { display: grid; grid-template-columns: 260px minmax(0, 1fr); gap: 16px; align-items: start; }
.user-list { display: grid; gap: 4px; padding: 12px; max-height: 70vh; overflow: auto; }
.search { display: flex; align-items: center; gap: 6px; padding: 7px 10px; margin-bottom: 6px; border: 1px solid var(--k-color-border); border-radius: 10px; color: var(--muted); }
.search:focus-within { border-color: var(--accent); }
.search input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; color: var(--ink); font: inherit; font-size: 13px; }
.user { display: grid; gap: 2px; padding: 8px 10px; border: 1px solid transparent; border-radius: 10px; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.user:hover { background: var(--qq-surface-2); }
.user.active { border-color: color-mix(in srgb, var(--accent) 40%, var(--line)); background: var(--qq-surface-2); }
.user strong { font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.user small { font-size: 12px; color: var(--muted); }
.empty { margin: 8px 4px; font-size: 13px; }

.user-detail { display: grid; gap: 10px; }
.user-detail.placeholder { font-size: 13px; }
.user-detail header { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.user-detail h2 { margin: 0; font-size: 18px; color: var(--ink); }
.user-detail header small { font-size: 12px; color: var(--muted); }
.user-detail header .el-button { display: inline-flex; gap: 5px; }
.profile { margin: 0; padding: 10px 12px; border-radius: 10px; background: var(--qq-surface-2); font-size: 13px; line-height: 1.7; }
.facts, .episodes { margin: 0; padding: 0; list-style: none; display: grid; }
.facts li { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; padding: 7px 0; border-bottom: 1px solid var(--line); font-size: 13px; }
.facts li:last-child { border-bottom: 0; }
.fact-text { flex: 1; min-width: 180px; color: var(--ink); }
.facts small { font-size: 12px; color: var(--muted); }
.facts.invalid .fact-text { color: var(--muted); text-decoration: line-through; }
.icon { display: grid; place-content: center; width: 26px; height: 26px; padding: 0; border: 0; border-radius: 7px; background: transparent; color: var(--muted); cursor: pointer; }
.icon:hover { color: var(--danger); background: var(--qq-danger-soft); }
.link { justify-self: start; padding: 2px 0; border: 0; background: transparent; color: var(--accent); font: inherit; font-size: 12px; cursor: pointer; }
.episodes li { padding: 8px 0; border-bottom: 1px solid var(--line); }
.episodes li:last-child { border-bottom: 0; }
.episodes small { font-size: 12px; color: var(--muted); }
.episodes p { margin: 3px 0 0; font-size: 13px; line-height: 1.7; color: var(--ink); }

@media (max-width: 760px) {
  .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .people { grid-template-columns: 1fr; }
  .user-list { max-height: 40vh; }
  .conversations th:nth-child(3), .conversations td:nth-child(3) { display: none; }
}
</style>
