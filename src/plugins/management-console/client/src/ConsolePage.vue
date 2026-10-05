<script setup lang="ts">
import { onMounted, type Component } from 'vue';
import { ElMessage } from 'element-plus';
import { RotateCw } from '@lucide/vue';
import type { BotServiceStatus, BotServiceUnit } from '@contracts';
import { useRuntimeStore, type ApplyState } from '@/stores/runtime';
import { refreshRuntimeOverview } from '@/stores/runtime-refresh';
import { rawApi, rawJsonBody } from '@/api/client';
defineProps<{ content: Component; title: string; home?: boolean }>();
const runtime = useRuntimeStore();
type ApplyRestartTarget = { unit: BotServiceUnit; previousInvocationId: string | null };
type ApplyRestartResponse = { targets: ApplyRestartTarget[]; apply: ApplyState };
const restartUnitLabels: Partial<Record<BotServiceUnit, string>> = {
  'qqbot-koishi.service': 'Koishi',
  'qqbot-voice-tts.service': '语音服务',
};

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function waitForRestartTargets(targets: ApplyRestartTarget[]): Promise<void> {
  await delay(1_200);
  for (let attempt = 0; attempt < 45; attempt += 1) {
    try {
      const services = await rawApi<BotServiceStatus[]>('/services');
      const current = new Map(services.map((service) => [service.unit, service]));
      const ready = targets.every((target) => {
        const status = current.get(target.unit);
        if (!status || (status.runtimeState !== 'healthy' && status.runtimeState !== 'degraded')) return false;
        const invocationId = status.controllerState.invocationId;
        return target.previousInvocationId === null || invocationId !== target.previousInvocationId;
      });
      if (ready) return;
    } catch {
      // Koishi 的计划重启会短暂中断 Admin API，恢复后继续验证新的 invocation。
    }
    await delay(1_000);
  }
  throw new Error('相关服务已收到重启指令，但 45 秒内没有恢复为新的运行实例。');
}

async function applyPendingRestart(): Promise<void> {
  if (!runtime.restartRequired || runtime.restartInProgress) return;
  runtime.beginRestart();
  let submitted = false;
  let completed = false;
  try {
    const result = await rawApi<ApplyRestartResponse>('/apply/restart', {
      method: 'POST',
      body: rawJsonBody({}),
    });
    submitted = result.targets.length > 0;
    runtime.updateApply(result.apply);
    if (!submitted) {
      ElMessage.info('当前没有等待应用的重启项');
      return;
    }
    await waitForRestartTargets(result.targets);
    await refreshRuntimeOverview();
    completed = true;
    const labels = result.targets.map((target) => restartUnitLabels[target.unit] ?? target.unit);
    ElMessage.success(`${labels.join('、')} 已重启，配置已生效`);
  } catch (error) {
    const message = error instanceof Error ? error.message : '智能重启失败';
    if (submitted) {
      await refreshRuntimeOverview();
      ElMessage.warning(message);
    } else {
      ElMessage.error(message);
    }
  } finally {
    runtime.finishRestart(completed);
  }
}


onMounted(() => void refreshRuntimeOverview());
</script>
<template>
  <k-layout container="qqbot-layout">
    <template #header><span class="qqbot-breadcrumb"><template v-if="!home">小祥<span>/</span></template><h1>{{ title }}</h1></span></template>
    <div class="qqbot-console-page">
      <Transition name="qqbot-fade">
        <div v-if="runtime.restartRequired" class="apply-settings" role="status">
          <RotateCw :size="17" class="apply-icon" :class="{ spinning: runtime.restartInProgress }" />
          <span>有已保存的配置等待重启生效</span>
          <el-button type="primary" size="small" :loading="runtime.restartInProgress" @click="applyPendingRestart">立即应用</el-button>
        </div>
      </Transition>
      <Transition name="qqbot-page" appear>
        <div class="qqbot-page-body"><component :is="content" /></div>
      </Transition>
    </div>
  </k-layout>
</template>
<style scoped>
.apply-settings { display:flex; align-items:center; gap:12px; margin-bottom:18px; padding:10px 12px 10px 16px; border-radius:12px; background:var(--accent-soft); color:var(--ink); border:1px solid color-mix(in srgb,var(--accent) 22%,transparent); }
.apply-settings > span { flex:1; font-size:13px; }
.apply-icon { color:var(--accent); flex:none; }
.apply-icon.spinning { animation:qqbot-spin 1s linear infinite; }
@keyframes qqbot-spin { to { transform:rotate(360deg); } }
</style>
