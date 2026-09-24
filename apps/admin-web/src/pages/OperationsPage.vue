<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { Activity, AudioLines, KeyRound, ScrollText } from '@lucide/vue';
import Status from './StatusPage.vue';
import Logs from './LogsPage.vue';
import Tts from './TtsPage.vue';
import Deployment from './RuntimeSettingsPage.vue';

const route = useRoute();
const sections = [
  { id: 'services', title: '服务与异常', icon: Activity, component: Status },
  { id: 'logs', title: '日志', icon: ScrollText, component: Logs },
  { id: 'voice', title: '语音诊断', icon: AudioLines, component: Tts },
  { id: 'deployment', title: '部署凭据', icon: KeyRound, component: Deployment },
];
const active = computed(() => sections.find(section => section.id === route.query.tab) ?? sections[0]);

const bar = ref<HTMLElement | null>(null);
const pill = ref({ left: 0, width: 0 });
async function placePill() {
  await nextTick();
  const current = bar.value?.querySelector<HTMLElement>('[aria-current="page"]');
  if (current) pill.value = { left: current.offsetLeft, width: current.offsetWidth };
}
watch(() => active.value.id, placePill);
onMounted(placePill);
</script>

<template>
  <nav ref="bar" class="segments" aria-label="运维功能">
    <span class="segments-pill" :style="{ transform: `translateX(${pill.left}px)`, width: `${pill.width}px` }" aria-hidden="true" />
    <router-link v-for="section in sections" :key="section.id" replace
      :to="{ path: '/qqbot-operations', query: { tab: section.id } }"
      :aria-current="active.id === section.id ? 'page' : undefined">
      <component :is="section.icon" :size="16" />{{ section.title }}
    </router-link>
  </nav>
  <Transition name="qqbot-fade" mode="out-in">
    <div :key="active.id"><component :is="active.component" /></div>
  </Transition>
</template>

<style scoped>
.segments { position:relative; display:inline-flex; max-width:100%; overflow-x:auto; scrollbar-width:none; gap:2px; margin-bottom:18px; padding:4px; border-radius:12px; background:var(--k-hover-bg); border:1px solid var(--line); }
.segments-pill { position:absolute; top:4px; bottom:4px; left:0; border-radius:9px; background:var(--surface); box-shadow:var(--qq-shadow-sm); transition:transform var(--qq-medium) var(--qq-ease),width var(--qq-medium) var(--qq-ease); }
.segments a { position:relative; flex:none; display:inline-flex; align-items:center; gap:7px; padding:7px 14px; border-radius:9px; color:var(--muted); text-decoration:none; font-size:13px; transition:color var(--qq-fast); }
.segments a:hover { color:var(--ink); }
.segments a[aria-current] { color:var(--accent); font-weight:600; }
</style>
