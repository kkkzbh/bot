<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import type { BotApplicationStatus, BotServiceRuntimeState, BotServiceUnit } from '@contracts';
import { rawApi, rawJsonBody } from '@/api/client';
import { refreshRuntimeOverview } from '@/stores/runtime-refresh';
import { useRuntimeStore } from '@/stores/runtime';

export type ServiceSummary = { total: number; running: number; healthy: number; degraded: number; stopped: number };
const emit = defineEmits<{ summary: [value: ServiceSummary] }>();
const runtime = useRuntimeStore();
const application = ref<BotApplicationStatus | null>(null);
const loadError = ref('');
const activeAction = ref('');
let timer: number | undefined;
const labels: Record<BotServiceRuntimeState, string> = {
  healthy: '运行正常', degraded: '部分组件异常', stopped: '已停止', unknown: '状态未知',
};
const tone = (state: BotServiceRuntimeState) => state === 'healthy' ? 'ok' : state === 'stopped' ? 'error' : state === 'degraded' ? 'warn' : '';
const names: Partial<Record<BotServiceUnit, string>> = {
  'qqbot-pmhq.service': 'QQ 客户端', 'qqbot-llbot.service': 'QQ 接入',
  'qqbot-koishi.service': '机器人运行时',
  'cloudflared-qqbot-hbu-jw.service': '校园公网连接',
  'cloudflared-qqbot-genshin.service': '原神公网连接',
  'cloudflared-qqbot-nte.service': '异环公网连接',
  'qqbot-voice-tts.service': '语音合成', 'qqbot-voice-tts-tailnet.service': '语音网关',
  'qqbot-embedding.service': '记忆检索',
  'qqbot-hbu-webvpn.service': '校园连接',
  'qqbot-sms-hub.service': '短信接收',
  'cloudflared-qqbot-sms.service': '短信公网连接',
};
function publish(value: BotApplicationStatus) {
  application.value = value;
  runtime.applicationState = value.runtimeState;
  const summary = { total: 1, running: Number(value.runtimeState === 'healthy' || value.runtimeState === 'degraded'),
    healthy: Number(value.runtimeState === 'healthy'), degraded: Number(value.runtimeState === 'degraded'),
    stopped: Number(value.runtimeState === 'stopped') };
  runtime.running = summary.running;
  runtime.total = 1;
  emit('summary', summary);
}
async function load() {
  try { publish(await rawApi<BotApplicationStatus>('/application')); loadError.value = ''; }
  catch (error) { loadError.value = error instanceof Error ? error.message : 'QQBot 状态加载失败'; }
}
async function run(action: 'start' | 'stop' | 'restart') {
  if (activeAction.value) return;
  if (action !== 'start') {
    try {
      await ElMessageBox.confirm(action === 'stop'
        ? '停止 QQBot？消息收发、业务任务、公网功能及原生控制台将停止。恢复需要通过 SSH 或独立控制接口启动服务。'
        : '重启 QQBot？运行中的业务会短暂中断，QQ 登录进程将保留。',
      action === 'stop' ? '停止 QQBot' : '重启 QQBot', { type: 'warning', confirmButtonText: '确认', cancelButtonText: '取消' });
    } catch { return; }
  }
  activeAction.value = action;
  try {
    publish(await rawApi<BotApplicationStatus>('/application/action', { method: 'POST', body: rawJsonBody({ action }) }));
    loadError.value = '';
    await refreshRuntimeOverview();
    ElMessage.success(action === 'start' ? 'QQBot 已启动' : action === 'stop' ? 'QQBot 已停止' : 'QQBot 已重启');
  } catch (error) { ElMessage.error(error instanceof Error ? error.message : 'QQBot 操作失败'); }
  finally { activeAction.value = ''; await load(); }
}
onMounted(() => { void load(); timer = window.setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 5000); });
onBeforeUnmount(() => window.clearInterval(timer));
defineExpose({ refresh: load });
</script>

<template>
  <article class="panel service-panel">
    <div v-if="loadError" class="panel-error" role="alert">{{ loadError }} <el-button size="small" @click="load">重试</el-button></div>
    <section v-if="application" class="application-row">
      <div class="application-title">
        <i class="status-dot" :class="[tone(application.runtimeState), { live: application.runtimeState === 'healthy' }]" />
        <div><strong>QQBot</strong><span>{{ labels[application.runtimeState] }}</span></div>
      </div>
      <div class="service-actions">
        <el-button size="small" :disabled="!application.canStart || !!activeAction" :loading="activeAction === 'start'" @click="run('start')">启动</el-button>
        <el-button size="small" :disabled="!application.canRestart || !!activeAction" :loading="activeAction === 'restart'" @click="run('restart')">重启</el-button>
        <el-button size="small" type="danger" plain :disabled="!application.canStop || !!activeAction" :loading="activeAction === 'stop'" @click="run('stop')">停止</el-button>
      </div>
    </section>
    <div v-else-if="!loadError" class="application-row"><div class="qqbot-skeleton skeleton" /></div>
    <ul v-if="application" class="components">
      <li v-for="component in application.components" :id="`runtime-service-${component.unit}`" :key="component.unit" :class="tone(component.runtimeState)">
        <i class="status-dot" :class="tone(component.runtimeState)" />
        <div>
          <strong>{{ names[component.unit] ?? component.description }}</strong>
          <span>{{ component.runtimeState === 'healthy' || component.runtimeState === 'stopped' ? labels[component.runtimeState] : component.healthDetail }}</span>
        </div>
      </li>
    </ul>
  </article>
</template>

<style scoped>
.service-panel { min-width: 0; overflow: hidden; }
.application-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 18px 20px; border-bottom: 1px solid var(--line); }
.application-title { display: flex; align-items: center; gap: 14px; }
.application-title .status-dot { width: 10px; height: 10px; }
.application-title strong { display: block; font-size: 16px; }
.application-title span { color: var(--muted); font-size: 12px; }
.skeleton { width: 200px; height: 36px; }
.service-actions { display: flex; gap: 6px; }
.service-actions :deep(.el-button + .el-button) { margin-left: 0; }
.panel-error { padding: 12px 18px; color: var(--danger); background: var(--qq-danger-soft); }
.components { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 10px; margin: 0; padding: 14px 20px 18px; list-style: none; }
.components li { display: flex; align-items: flex-start; gap: 10px; padding: 10px 12px; border-radius: 10px; background: var(--qq-surface-2); border: 1px solid var(--line); }
.components li.warn { background: var(--qq-warn-soft); }
.components li.error { background: var(--qq-danger-soft); }
.components .status-dot { margin-top: 6px; }
.components div { min-width: 0; display: grid; gap: 2px; }
.components strong { font-size: 13px; font-weight: 600; }
.components span { color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
@media (max-width: 620px) { .application-row { flex-direction: column; align-items: flex-start; } }
</style>
