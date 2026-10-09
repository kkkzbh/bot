<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { BotApplicationStatus, BotServiceRuntimeState, BotServiceUnit, OperationalEventItem } from '@contracts';
import type { AdminAuthStatus, AdminTtsHealthStatus } from '../../../../../types/admin.js';
import { ArrowRight, AudioLines, BookOpen, Cable, CircleCheck, GraduationCap, Gamepad2, MessageCircleMore, MessagesSquare, Puzzle, ToggleRight, Wrench } from '@lucide/vue';
import { rawApi } from '@/api/client';
import { useRuntimeStore } from '@/stores/runtime';

type Overview = {
  currentModel: { title: string; model: string; authStatus: AdminAuthStatus } | null;
  globalDefaultPresetId: string | null;
  tts: { status: AdminTtsHealthStatus };
  events: { openCount: number; pending: OperationalEventItem[] };
  apply: { restartRequired: boolean; reasons: string[] };
};

const runtime = useRuntimeStore();
const application = ref<BotApplicationStatus | null>(null);
const overview = ref<Overview | null>(null);
const loadError = ref('');
const presetNames = ref<Record<string, string>>({});
const presetName = computed(() => overview.value?.globalDefaultPresetId
  ? presetNames.value[overview.value.globalDefaultPresetId] ?? overview.value.globalDefaultPresetId : '—');
let timer: number | undefined;

const unitNames: Partial<Record<BotServiceUnit, string>> = {
  'qqbot-pmhq.service': 'QQ 客户端', 'qqbot-llbot.service': 'QQ 接入', 'qqbot-koishi.service': '机器人',
  'cloudflared-qqbot-hbu-jw.service': '校园公网', 'cloudflared-qqbot-genshin.service': '原神公网',
  'cloudflared-qqbot-nte.service': '异环公网',
  'qqbot-voice-tts.service': '语音合成', 'qqbot-voice-tts-tailnet.service': '语音网关',
  'qqbot-embedding.service': '记忆检索',
  'qqbot-hbu-webvpn.service': '校园连接',
  'qqbot-sms-hub.service': '短信接收',
  'cloudflared-qqbot-sms.service': '短信公网连接',
};
const stateText: Record<BotServiceRuntimeState, string> = { healthy: '运行正常', degraded: '部分组件异常', stopped: '已停止', unknown: '状态未知' };
const tone = (state: BotServiceRuntimeState) => state === 'healthy' ? 'ok' : state === 'stopped' ? 'error' : state === 'degraded' ? 'warn' : '';
const authText: Record<AdminAuthStatus, [string, string]> = {
  ready: ['已连接', 'ok'], pending: ['登录中', 'warn'], unauthenticated: ['未登录', 'error'], expired: ['登录已过期', 'error'], error: ['连接异常', 'error'],
};
const ttsText: Record<AdminTtsHealthStatus, [string, string]> = {
  ok: ['正常', 'ok'], degraded: ['不稳定', 'warn'], unreachable: ['无法连接', 'error'], unknown: ['未检测', ''],
};

const greeting = computed(() => {
  const hour = new Date().getHours();
  return hour < 6 ? '夜深了' : hour < 11 ? '早上好' : hour < 14 ? '中午好' : hour < 18 ? '下午好' : '晚上好';
});
const healthyCount = computed(() => application.value?.components.filter(item => item.runtimeState === 'healthy').length ?? 0);
const summary = computed(() => {
  const app = application.value;
  if (!app) return '';
  if (app.runtimeState === 'stopped') return '机器人已停止，可在运维中重新启动。';
  const total = app.components.length;
  return healthyCount.value === total ? `${total} 个组件全部正常运行` : `${total - healthyCount.value} 个组件需要关注`;
});

const shortcuts = [
  { title: '自然触发', desc: '何时主动参与群聊', to: '/plugins/natural-trigger-config', icon: MessageCircleMore },
  { title: '功能开关', desc: '各群可用的功能', to: '/plugins/feature-policy', icon: ToggleRight },
  { title: '防撤回', desc: '生效群与开关', to: '/plugins/anti-recall', icon: MessagesSquare },
  { title: '教务系统', desc: '成绩、课表与登录保活', to: '/plugins/hbu-jw', icon: GraduationCap },
  { title: '学习通', desc: '课程任务与截止提醒', to: '/plugins/chaoxing', icon: GraduationCap },
  { title: '原神', desc: '米游社绑定与自动签到', to: '/plugins/genshin', icon: Gamepad2 },
  { title: '联网搜索', desc: '搜索服务与抓取限制', to: '/plugins/web', icon: Wrench },
  { title: '全部插件', desc: '完整的插件配置树', to: '/plugins/qqbot', icon: Puzzle },
];

async function load() {
  try {
    application.value = await rawApi<BotApplicationStatus>('/application');
    runtime.applicationState = application.value.runtimeState;
    if (application.value.components.find(item => item.unit === 'qqbot-koishi.service')?.runtimeState !== 'stopped') {
      overview.value = await rawApi<Overview>('/overview');
      runtime.openEventCount = overview.value.events.openCount;
      runtime.updateApply(overview.value.apply);
    }
    loadError.value = '';
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : '状态读取失败';
  }
}
function when(time: number) {
  const minutes = Math.round((Date.now() - time) / 60_000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  if (minutes < 1440) return `${Math.round(minutes / 60)} 小时前`;
  return `${Math.round(minutes / 1440)} 天前`;
}
onMounted(() => {
  void load();
  void rawApi<{ contextPresets: { id: string; displayName: string }[] }>('/context-presets')
    .then(result => { presetNames.value = Object.fromEntries(result.contextPresets.map(item => [item.id, item.displayName])); }, () => {});
  timer = window.setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 10_000);
});
onBeforeUnmount(() => window.clearInterval(timer));
</script>

<template>
  <div class="home">
    <section class="hero" :class="application ? tone(application.runtimeState) : ''">
      <div class="hero-sparkles" aria-hidden="true"><i>✦</i><i>✧</i><i>✦</i></div>
      <div class="hero-main">
        <p class="hero-greeting">{{ greeting }}</p>
        <h2 v-if="application" class="hero-state">
          <i class="status-dot" :class="[tone(application.runtimeState), { live: application.runtimeState === 'healthy' }]" />
          小祥{{ stateText[application.runtimeState] }}
        </h2>
        <div v-else-if="!loadError" class="qqbot-skeleton hero-skeleton" />
        <h2 v-else class="hero-state"><i class="status-dot error" />无法读取运行状态</h2>
        <p class="hero-summary">{{ loadError || summary }}</p>
        <TransitionGroup v-if="application" tag="ul" name="chip" class="hero-chips" appear>
          <li v-for="(item, index) in application.components" :key="item.unit" :style="{ '--delay': `${index * 45}ms` }" :title="item.healthDetail">
            <i class="status-dot" :class="tone(item.runtimeState)" />{{ unitNames[item.unit] ?? item.description }}
          </li>
        </TransitionGroup>
      </div>
      <router-link to="/qqbot-operations" class="hero-action">运维<ArrowRight :size="16" /></router-link>
    </section>

    <section class="tiles">
      <router-link to="/intelligence/models" class="tile" style="--delay:0ms">
        <span class="tile-icon"><Cable :size="18" /></span>
        <span class="tile-label">主对话模型</span>
        <strong class="tile-value">{{ overview?.currentModel?.title ?? (overview ? '未配置' : '—') }}</strong>
        <span v-if="overview?.currentModel" class="tile-meta">
          <i class="status-dot" :class="authText[overview.currentModel.authStatus][1]" />{{ authText[overview.currentModel.authStatus][0] }}
          <span class="mono">{{ overview.currentModel.model.split('/').pop() }}</span>
        </span>
      </router-link>
      <router-link to="/persona" class="tile" style="--delay:60ms">
        <span class="tile-icon"><BookOpen :size="18" /></span>
        <span class="tile-label">默认人设</span>
        <strong class="tile-value">{{ presetName }}</strong>
        <span class="tile-meta">编辑人设与示例对话</span>
      </router-link>
      <router-link to="/plugins/voice" class="tile" style="--delay:120ms">
        <span class="tile-icon"><AudioLines :size="18" /></span>
        <span class="tile-label">语音服务</span>
        <strong class="tile-value">{{ overview ? ttsText[overview.tts.status][0] : '—' }}</strong>
        <span class="tile-meta"><i v-if="overview" class="status-dot" :class="ttsText[overview.tts.status][1]" />试听与连接诊断</span>
      </router-link>
    </section>

    <section class="columns">
      <article class="card">
        <header>
          <h2>待处理异常<span v-if="overview?.events.openCount" class="badge">{{ overview.events.openCount }}</span></h2>
          <router-link to="/qqbot-operations" class="more">全部<ArrowRight :size="14" /></router-link>
        </header>
        <TransitionGroup v-if="overview?.events.pending.length" tag="ul" name="chip" class="events" appear>
          <li v-for="(event, index) in overview.events.pending.slice(0, 5)" :key="event.id" :style="{ '--delay': `${index * 50}ms` }">
            <router-link :to="{ path: '/qqbot-operations', query: { event: String(event.id) } }">
              <i class="status-dot" :class="event.severity === 'error' ? 'error' : 'warn'" />
              <span class="event-text"><strong>{{ event.title }}</strong><small>{{ event.summary }}</small></span>
              <span class="event-side">
                <span v-if="event.occurrenceCount > 1" class="times">×{{ event.occurrenceCount > 999 ? '999+' : event.occurrenceCount }}</span>
                <time>{{ when(event.lastOccurredAt) }}</time>
              </span>
            </router-link>
          </li>
        </TransitionGroup>
        <div v-else-if="overview" class="all-clear"><CircleCheck :size="28" /><span>一切正常，没有待处理异常</span></div>
        <div v-else class="events-loading"><div v-for="n in 3" :key="n" class="qqbot-skeleton" /></div>
      </article>

      <article class="card">
        <header><h2>常用配置</h2></header>
        <nav class="shortcuts" aria-label="常用配置">
          <router-link v-for="(item, index) in shortcuts" :key="item.to" :to="item.to" class="shortcut" :style="{ '--delay': `${index * 40}ms` }">
            <span class="shortcut-icon"><component :is="item.icon" :size="18" /></span>
            <span><strong>{{ item.title }}</strong><small>{{ item.desc }}</small></span>
            <ArrowRight :size="15" class="shortcut-arrow" />
          </router-link>
        </nav>
      </article>
    </section>
  </div>
</template>

<style scoped>
.home { display:grid; gap:18px; max-width:1240px; }
.hero { position:relative; overflow:hidden; display:flex; align-items:flex-start; gap:20px; padding:26px 28px 22px; border-radius:20px; background:var(--qq-hero); border:1px solid var(--line); box-shadow:var(--qq-shadow-sm); }
.hero-main { position:relative; flex:1; min-width:0; }
.hero-greeting { margin:0; color:var(--muted); font-size:13px; letter-spacing:1px; }
.hero-state { display:flex; align-items:center; gap:12px; margin:6px 0 4px; font-size:26px; font-weight:750; letter-spacing:.5px; color:var(--ink); }
.hero-state .status-dot { width:11px; height:11px; }
.hero-skeleton { width:240px; height:34px; margin:6px 0 4px; }
.hero-summary { margin:0; color:var(--k-text-normal); font-size:13px; min-height:20px; }
.hero-chips { display:flex; flex-wrap:wrap; gap:8px; margin:18px 0 0; padding:0; list-style:none; }
.hero-chips li { display:inline-flex; align-items:center; gap:7px; padding:5px 11px; border-radius:999px; font-size:12px; color:var(--k-text-normal); background:var(--qq-glass); border:1px solid var(--line); backdrop-filter:blur(6px); }
.hero-action { position:relative; flex:none; display:inline-flex; align-items:center; gap:6px; padding:8px 14px; border-radius:10px; color:var(--accent); text-decoration:none; font-size:13px; font-weight:600; background:var(--qq-glass); border:1px solid var(--line); transition:gap var(--qq-fast) var(--qq-ease),box-shadow var(--qq-fast); }
.hero-action:hover { gap:10px; box-shadow:var(--qq-shadow-sm); }
.hero-sparkles i { position:absolute; font-style:normal; color:var(--accent); opacity:.18; animation:float 7s ease-in-out infinite; pointer-events:none; }
.hero-sparkles i:nth-child(1) { right:120px; top:14px; font-size:44px; }
.hero-sparkles i:nth-child(2) { right:64px; bottom:12px; font-size:26px; animation-delay:-2.3s; }
.hero-sparkles i:nth-child(3) { right:220px; bottom:-8px; font-size:70px; opacity:.08; animation-delay:-4.6s; }
@keyframes float { 0%,100% { transform:translateY(0) rotate(0); } 50% { transform:translateY(-8px) rotate(12deg); } }

.tiles { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:14px; }
.tile { position:relative; display:grid; grid-template-columns:auto 1fr; grid-template-areas:"icon label" "value value" "meta meta"; align-items:center; gap:6px 10px; padding:16px 18px; border-radius:16px; text-decoration:none; color:var(--ink); background:var(--surface); border:1px solid var(--line); box-shadow:var(--qq-shadow-sm); animation:rise var(--qq-medium) var(--qq-ease) both; animation-delay:var(--delay); transition:transform var(--qq-medium) var(--qq-ease),box-shadow var(--qq-medium) var(--qq-ease),border-color var(--qq-fast); }
.tile:hover { transform:translateY(-3px); box-shadow:var(--qq-shadow-md); border-color:color-mix(in srgb,var(--accent) 30%,var(--line)); }
.tile-icon { grid-area:icon; display:grid; place-content:center; width:32px; height:32px; border-radius:10px; color:var(--accent); background:var(--accent-soft); }
.tile-label { grid-area:label; color:var(--muted); font-size:12px; }
.tile-value { grid-area:value; margin-top:6px; font-size:18px; font-weight:700; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.tile-meta { grid-area:meta; display:flex; align-items:center; gap:7px; min-width:0; color:var(--muted); font-size:12px; }
.tile-meta .mono { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; opacity:.8; }

.columns { display:grid; grid-template-columns:minmax(0,1.35fr) minmax(0,1fr); gap:14px; align-items:start; }
.card { border-radius:16px; background:var(--surface); border:1px solid var(--line); box-shadow:var(--qq-shadow-sm); overflow:hidden; }
.card header { display:flex; align-items:center; justify-content:space-between; padding:14px 18px; border-bottom:1px solid var(--line); }
.card h2 { display:flex; align-items:center; gap:8px; margin:0; font-size:14px; font-weight:650; }
.badge { min-width:20px; height:20px; padding:0 6px; box-sizing:border-box; display:grid; place-content:center; border-radius:10px; font-size:11px; color:#fff; background:var(--danger); }
.more { display:inline-flex; align-items:center; gap:4px; color:var(--accent); font-size:12px; text-decoration:none; transition:gap var(--qq-fast); }
.more:hover { gap:8px; }
.events { margin:0; padding:6px; list-style:none; }
.events a { display:flex; align-items:center; gap:12px; padding:10px 12px; border-radius:10px; color:inherit; text-decoration:none; transition:background-color var(--qq-fast); }
.events a:hover { background:var(--k-hover-bg); }
.event-text { flex:1; min-width:0; display:grid; gap:2px; }
.event-text strong { font-size:13px; font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.event-text small { color:var(--muted); font-size:12px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.event-side { flex:none; display:grid; justify-items:end; gap:2px; color:var(--muted); font-size:11px; }
.times { padding:0 6px; border-radius:6px; background:var(--qq-warn-soft); color:var(--warning); font-weight:600; }
.events-loading { display:grid; gap:10px; padding:16px 18px; }
.events-loading > div { height:38px; }
.all-clear { display:grid; justify-items:center; gap:10px; padding:36px 0; color:var(--success); font-size:13px; }
.all-clear span { color:var(--muted); }
.shortcuts { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); padding:6px; }
.shortcut { display:flex; align-items:center; gap:12px; padding:10px 12px; border-radius:10px; color:inherit; text-decoration:none; animation:rise var(--qq-medium) var(--qq-ease) both; animation-delay:var(--delay); transition:background-color var(--qq-fast); }
.shortcut:hover { background:var(--k-hover-bg); }
.shortcut > span:nth-child(2) { flex:1; min-width:0; display:grid; gap:2px; }
.shortcut strong { font-size:13px; font-weight:600; }
.shortcut small { color:var(--muted); font-size:12px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.shortcut-icon { flex:none; display:grid; place-content:center; width:34px; height:34px; border-radius:10px; color:var(--accent); background:var(--accent-soft); transition:transform var(--qq-medium) var(--qq-spring); }
.shortcut:hover .shortcut-icon { transform:scale(1.08) rotate(-6deg); }
.shortcut-arrow { color:var(--muted); opacity:0; transform:translateX(-6px); transition:opacity var(--qq-fast),transform var(--qq-fast) var(--qq-ease); }
.shortcut:hover .shortcut-arrow { opacity:1; transform:none; }

.chip-enter-active { transition:opacity var(--qq-medium) var(--qq-ease),transform var(--qq-medium) var(--qq-ease); transition-delay:var(--delay); }
.chip-enter-from { opacity:0; transform:translateY(6px); }
@keyframes rise { from { opacity:0; transform:translateY(10px); } }

@media (max-width:1180px) { .columns { grid-template-columns:1fr; } }
@media (max-width:760px) {
  .shortcuts { grid-template-columns:1fr; }
  .tiles { grid-template-columns:1fr; }
  .hero { flex-direction:column; padding:20px; }
  .hero-state { font-size:22px; }
}
@media (prefers-reduced-motion:reduce) { .hero-sparkles i,.tile,.shortcut { animation:none; } }
</style>
