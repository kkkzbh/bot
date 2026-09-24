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
const names: Partial<Record<BotServiceUnit, string>> = {
  'qqbot-pmhq.service': 'QQ 客户端', 'qqbot-llbot.service': 'QQ 接入',
  'qqbot-koishi.service': '机器人运行时',
  'cloudflared-qqbot-hbu-jw.service': '校园公网连接',
  'cloudflared-qqbot-genshin.service': '原神公网连接',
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
    <div class="panel-head"><h2>服务管理</h2></div>
    <div v-if="loadError" class="panel-error" role="alert">{{ loadError }} <el-button size="small" @click="load">重试</el-button></div>
    <section v-if="application" class="application-row">
      <strong>QQBot</strong>
      <span class="service-state"><i class="status-dot" :class="application.runtimeState === 'healthy' ? 'ok' : application.runtimeState === 'stopped' ? 'error' : 'warn'" />{{ labels[application.runtimeState] }}</span>
      <div class="service-actions">
        <el-button size="small" :disabled="!application.canStart || !!activeAction" :loading="activeAction === 'start'" @click="run('start')">启动</el-button>
        <el-button size="small" :disabled="!application.canRestart || !!activeAction" :loading="activeAction === 'restart'" @click="run('restart')">重启</el-button>
        <el-button size="small" type="danger" plain :disabled="!application.canStop || !!activeAction" :loading="activeAction === 'stop'" @click="run('stop')">停止</el-button>
      </div>
    </section>
    <details v-if="application" class="components">
      <summary>组件状态</summary>
      <div v-for="component in application.components" :id="`runtime-service-${component.unit}`" :key="component.unit" class="component-row">
        <span>{{ names[component.unit] ?? component.description }}</span>
        <span>{{ labels[component.runtimeState] }}</span>
        <p v-if="component.runtimeState !== 'healthy' && component.runtimeState !== 'stopped'">{{ component.healthDetail }}</p>
      </div>
    </details>
  </article>
</template>

<style scoped>
.service-panel { min-width: 0; overflow: hidden; }
.application-row { display: grid; grid-template-columns: minmax(100px, 1fr) minmax(150px, 1fr) auto; align-items: center; gap: 16px; padding: 18px; }
.service-state { display: inline-flex; align-items: center; gap: 8px; }
.service-actions { display: flex; gap: 6px; }
.service-actions :deep(.el-button + .el-button) { margin-left: 0; }
.panel-error { padding: 12px 18px; color: #9b3141; }
.components { border-top: 1px solid var(--line); padding: 12px 18px; }
.components summary { cursor: pointer; color: var(--muted); }
.component-row { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; padding: 10px 0; }
.component-row p { grid-column: 1 / -1; margin: 0; }
@media (max-width: 620px) { .application-row { grid-template-columns: 1fr; } }
</style>
