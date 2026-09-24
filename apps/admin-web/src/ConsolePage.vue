<script setup lang="ts">
import { onMounted, type Component } from 'vue';
import { ElMessage } from 'element-plus';
import { Moon, Sun, Sparkles } from '@lucide/vue';
import { useConfig, useColorMode } from '@koishijs/client';
import { navigation, navigationGroups } from './navigation';
import type { BotServiceStatus, BotServiceUnit } from '@contracts';
import { useRuntimeStore, type ApplyState } from '@/stores/runtime';
import { refreshRuntimeOverview } from '@/stores/runtime-refresh';
import { rawApi, rawJsonBody } from '@/api/client';
defineProps<{ content: Component; title: string; description: string; group: string; pageProps?: Record<string, unknown> }>();
const runtime = useRuntimeStore();
type ApplyRestartTarget = { unit: BotServiceUnit; previousInvocationId: string | null };
type ApplyRestartResponse = { targets: ApplyRestartTarget[]; apply: ApplyState };
const restartUnitLabels: Partial<Record<BotServiceUnit, string>> = {
  'qqbot-koishi.service': 'Koishi',
  'qqbot-voice-tts.service': '语音服务',
};
const preferences = useConfig(true);
const colorMode = useColorMode();
function toggleTheme() { preferences.value.theme.mode = colorMode.value === 'light' ? 'dark' : 'light'; }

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
  <k-layout left="qqbot-aside" container="qqbot-layout">
    <template #left>
      <div class="qqbot-navigation">
        <router-link to="/qqbot-operations" class="qqbot-brand"><Sparkles :size="22" /><span>小祥<small>管理控制台</small></span></router-link>
        <nav aria-label="管理功能">
          <section v-for="category in navigationGroups" :key="category" class="nav-group">
            <h2>{{ category }}</h2>
            <router-link v-for="item in navigation.filter(item => item.group === category)" :key="item.id" :to="item.path" class="nav-entry">
              <component :is="item.icon" :size="19" :stroke-width="1.75" /><span>{{ item.title }}</span>
            </router-link>
          </section>
        </nav>
        <div class="qqbot-nav-footer"><span class="brand-star">✦</span><span>小祥的工作空间</span></div>
      </div>
    </template>
    <template #header><span class="qqbot-breadcrumb">{{ group }}<span>/</span><strong>{{ title }}</strong></span></template>
    <template #menu><button class="qqbot-theme-toggle" :aria-label="colorMode === 'light' ? '切换深色主题' : '切换浅色主题'" :title="colorMode === 'light' ? '切换深色主题' : '切换浅色主题'" @click="toggleTheme"><Moon v-if="colorMode === 'light'" :size="20" /><Sun v-else :size="20" /></button></template>
    <div class="qqbot-console-page">
      <header class="qqbot-page-heading"><h1>{{ title }}</h1><p>{{ description }}</p></header>
      <div v-if="runtime.restartRequired" class="apply-settings" role="status">
        <span>已保存的配置等待重启生效</span>
        <el-button :loading="runtime.restartInProgress" @click="applyPendingRestart">应用配置</el-button>
      </div>
      <component :is="content" v-bind="pageProps" />
    </div>
  </k-layout>
</template>
<style scoped>
.apply-settings { display:flex; align-items:center; justify-content:space-between; gap:16px; margin-bottom:20px; padding:12px 16px; border-radius:10px; background:var(--accent-soft); color:var(--ink); }
</style>
