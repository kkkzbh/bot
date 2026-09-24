<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useColorMode, useConfig, useContext } from '@koishijs/client';
import { ChevronRight, Moon, Settings2, Sun } from '@lucide/vue';
import { hiddenPages, homePath, nativePageNames, navigationGroups } from './navigation';
import { useRuntimeStore } from '@/stores/runtime';
import { refreshRuntimeOverview } from '@/stores/runtime-refresh';

const ctx = useContext();
const route = useRoute();
const preferences = useConfig(true);
const colorMode = useColorMode();
const runtime = useRuntimeStore();

const visible = computed(() => Object.values(ctx.$router.pages).filter(page =>
  !page.disabled() && !hiddenPages.has(page.id) && !preferences.value.activities?.[page.id]?.hidden));
const groups = computed(() => navigationGroups.map(group => ({
  name: group.name,
  pages: group.pages.flatMap(id => visible.value.filter(page => page.id === id)),
})).filter(group => group.pages.length));
const placed = computed(() => new Set([...navigationGroups.flatMap(group => group.pages), 'settings']));
const more = computed(() => visible.value.filter(page => !placed.value.has(page.id)).sort((a, b) => b.order - a.order));
const settings = computed(() => visible.value.find(page => page.id === 'settings'));
const moreOpen = ref(false);

const status = computed(() => {
  if (runtime.shellState === 'error') return { tone: 'error', text: '状态读取失败' };
  if (runtime.shellState === 'loading' || !runtime.applicationState) return { tone: '', text: '正在读取状态' };
  return {
    healthy: { tone: 'ok', text: '运行正常' },
    degraded: { tone: 'warn', text: '部分组件异常' },
    stopped: { tone: 'error', text: '已停止' },
    unknown: { tone: '', text: '状态未知' },
  }[runtime.applicationState];
});

function toggleTheme() { preferences.value.theme.mode = colorMode.value === 'light' ? 'dark' : 'light'; }

const nav = ref<HTMLElement | null>(null);
const indicator = ref({ top: 0, height: 0, visible: false });
async function placeIndicator() {
  await nextTick();
  const active = nav.value?.querySelector<HTMLElement>('.qqbot-nav-entry.active');
  if (!nav.value || !active || !active.offsetParent) { indicator.value.visible = false; return; }
  const box = nav.value.getBoundingClientRect();
  const item = active.getBoundingClientRect();
  indicator.value = { top: item.top - box.top + nav.value.scrollTop, height: item.height, visible: true };
}
watch(() => [route.path, groups.value.length, more.value.length, moreOpen.value], placeIndicator);

let timer: number | undefined;
const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => void placeIndicator());
onMounted(() => {
  void refreshRuntimeOverview();
  timer = window.setInterval(() => { if (document.visibilityState === 'visible') void refreshRuntimeOverview(); }, 15_000);
  if (nav.value) observer?.observe(nav.value);
  moreOpen.value = more.value.some(page => route.path.startsWith(page.path.replace(/:.+/, '')));
  void placeIndicator();
});
onBeforeUnmount(() => { window.clearInterval(timer); observer?.disconnect(); });
</script>

<template>
  <Teleport to="body">
    <aside class="qqbot-global-navigation">
      <div class="qqbot-nav">
        <router-link :to="homePath" class="qqbot-brand" aria-label="小祥控制台首页">
          <span class="qqbot-brand-mark" aria-hidden="true">✦</span>
          <span class="qqbot-brand-name">小祥<small>控制台</small></span>
        </router-link>

        <nav ref="nav" class="qqbot-nav-list" aria-label="管理功能">
          <span class="qqbot-nav-indicator" :class="{ visible: indicator.visible }"
            :style="{ transform: `translateY(${indicator.top}px)`, height: `${indicator.height}px` }" aria-hidden="true" />
          <section v-for="group in groups" :key="group.name" class="qqbot-nav-group">
            <h2 v-if="group.name">{{ group.name }}</h2>
            <k-activity-link v-for="page in group.pages" :id="page.id" :key="page.id" class="qqbot-nav-entry">
              <span class="qqbot-nav-icon"><k-icon :name="page.icon" /></span><span>{{ nativePageNames[page.id] ?? page.name }}</span>
            </k-activity-link>
          </section>
          <section v-if="more.length" class="qqbot-nav-group">
            <button type="button" class="qqbot-nav-more" :aria-expanded="moreOpen" @click="moreOpen = !moreOpen">
              <ChevronRight :size="14" class="chevron" /><span>更多</span>
            </button>
            <div class="qqbot-nav-collapse" :class="{ open: moreOpen }">
              <div>
                <k-activity-link v-for="page in more" :id="page.id" :key="page.id" class="qqbot-nav-entry" :tabindex="moreOpen ? undefined : -1">
                  <span class="qqbot-nav-icon"><k-icon :name="page.icon" /></span><span>{{ nativePageNames[page.id] ?? page.name }}</span>
                </k-activity-link>
              </div>
            </div>
          </section>
        </nav>

        <footer class="qqbot-nav-footer">
          <router-link to="/qqbot-operations" class="qqbot-status-capsule" :title="`机器人${status.text}`">
            <i class="status-dot" :class="[status.tone, { live: status.tone === 'ok' }]" />
            <span class="label">{{ status.text }}</span>
            <span v-if="runtime.openEventCount" class="count" :title="`${runtime.openEventCount} 条待处理异常`">{{ runtime.openEventCount > 99 ? '99+' : runtime.openEventCount }}</span>
          </router-link>
          <div class="qqbot-nav-tools">
            <button type="button" class="qqbot-icon-button" :aria-label="colorMode === 'light' ? '切换到夜间主题' : '切换到日间主题'"
              :title="colorMode === 'light' ? '夜间主题' : '日间主题'" @click="toggleTheme">
              <Transition name="qqbot-swap" mode="out-in">
                <Moon v-if="colorMode === 'light'" key="moon" :size="18" /><Sun v-else key="sun" :size="18" />
              </Transition>
            </button>
            <k-activity-link v-if="settings" id="settings" class="qqbot-icon-button" aria-label="偏好设置" title="偏好设置">
              <Settings2 :size="18" />
            </k-activity-link>
          </div>
        </footer>
      </div>
    </aside>
  </Teleport>
</template>

<style>
.qqbot-nav { display:flex; flex-direction:column; min-height:100%; padding:22px 14px 14px; box-sizing:border-box; color:var(--k-text-dark); }
.qqbot-brand { display:flex; align-items:center; gap:11px; margin:0 6px 26px; text-decoration:none; color:var(--k-text-dark); }
.qqbot-brand-mark { display:grid; place-content:center; width:36px; height:36px; border-radius:11px; color:#fff; font-size:19px; background:linear-gradient(135deg,#7c7ff0,#b58ce8 60%,#ef9ac2); box-shadow:0 6px 16px -6px #7c7ff0aa; transition:transform var(--qq-medium) var(--qq-spring); }
.qqbot-brand:hover .qqbot-brand-mark { transform:rotate(-12deg) scale(1.06); }
.qqbot-brand-name { font-size:20px; font-weight:750; letter-spacing:1px; line-height:1.1; }
.qqbot-brand-name small { display:block; margin-top:3px; font-size:11px; letter-spacing:3px; color:var(--k-text-light); font-weight:500; }

.qqbot-nav-list { position:relative; }
.qqbot-nav-indicator { position:absolute; left:0; right:0; top:0; border-radius:10px; background:var(--k-color-primary-fade); opacity:0; pointer-events:none; transition:transform var(--qq-medium) var(--qq-ease),height var(--qq-medium) var(--qq-ease),opacity var(--qq-fast); }
.qqbot-nav-indicator::before { content:""; position:absolute; left:0; top:25%; bottom:25%; width:3px; border-radius:3px; background:var(--k-color-primary); }
.qqbot-nav-indicator.visible { opacity:1; }
.qqbot-nav-group { position:relative; margin:0 0 18px; }
.qqbot-nav-group h2 { margin:0 12px 6px; font-size:11px; letter-spacing:2px; color:var(--k-text-light); font-weight:600; }
.qqbot-nav-entry { position:relative; display:flex; align-items:center; gap:11px; min-height:40px; padding:0 13px; margin:2px 0; color:var(--k-text-normal); text-decoration:none; border-radius:10px; font-size:14px; transition:background-color var(--qq-fast),color var(--qq-fast); }
.qqbot-nav-icon { flex:none; display:grid; place-items:center; width:20px; height:20px; transition:transform var(--qq-medium) var(--qq-spring); }
.qqbot-nav-icon > svg { width:20px; height:20px; }
.qqbot-nav-entry span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.qqbot-nav-entry:hover { color:var(--k-color-primary); background:color-mix(in srgb,var(--k-hover-bg) 70%,transparent); }
.qqbot-nav-entry:hover .qqbot-nav-icon { transform:scale(1.1); }
.qqbot-nav-entry.active { color:var(--k-color-primary); background:transparent; font-weight:600; }
.qqbot-nav-more { display:flex; align-items:center; gap:6px; width:100%; margin:0; padding:6px 12px; border:0; background:none; color:var(--k-text-light); font:inherit; font-size:12px; letter-spacing:1px; cursor:pointer; border-radius:8px; }
.qqbot-nav-more:hover { color:var(--k-text-normal); }
.qqbot-nav-more .chevron { transition:transform var(--qq-medium) var(--qq-ease); }
.qqbot-nav-more[aria-expanded="true"] .chevron { transform:rotate(90deg); }
.qqbot-nav-collapse { display:grid; grid-template-rows:0fr; transition:grid-template-rows var(--qq-medium) var(--qq-ease); }
.qqbot-nav-collapse.open { grid-template-rows:1fr; }
.qqbot-nav-collapse > div { overflow:hidden; }

.qqbot-nav-footer { margin-top:auto; padding-top:14px; display:flex; align-items:center; gap:6px; border-top:1px solid var(--k-color-divider); }
.qqbot-status-capsule { flex:1; min-width:0; display:flex; align-items:center; gap:9px; height:36px; padding:0 11px; border-radius:10px; color:var(--k-text-normal); text-decoration:none; font-size:12px; background:var(--k-card-bg); border:1px solid var(--k-color-divider); transition:border-color var(--qq-fast),box-shadow var(--qq-fast); }
.qqbot-status-capsule:hover { border-color:var(--k-color-border); box-shadow:var(--qq-shadow-sm); }
.qqbot-status-capsule .label { flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.qqbot-status-capsule .count { min-width:18px; height:18px; padding:0 5px; box-sizing:border-box; display:grid; place-content:center; border-radius:9px; font-size:10px; font-weight:700; color:#fff; background:var(--k-color-danger); }
.qqbot-nav-tools { display:flex; gap:2px; }
.qqbot-icon-button { display:grid; place-content:center; width:36px; height:36px; border:0; border-radius:10px; background:transparent; color:var(--k-text-normal); cursor:pointer; overflow:hidden; transition:background-color var(--qq-fast),color var(--qq-fast); }
.qqbot-icon-button:hover,.qqbot-icon-button.active { background:var(--k-hover-bg); color:var(--k-color-primary); }
.qqbot-swap-enter-active,.qqbot-swap-leave-active { transition:transform var(--qq-medium) var(--qq-spring),opacity var(--qq-fast); }
.qqbot-swap-enter-from { transform:rotate(-90deg) scale(.5); opacity:0; }
.qqbot-swap-leave-to { transform:rotate(90deg) scale(.5); opacity:0; }
@media(max-width:768px) { .qqbot-nav { padding:18px 10px 12px; } .qqbot-brand { margin-bottom:20px; } .qqbot-nav-footer { flex-wrap:wrap; } .qqbot-status-capsule { flex-basis:100%; } }
</style>
