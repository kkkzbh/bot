<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { AudioLines, ChevronRight, Play, RefreshCw } from '@lucide/vue';
import PendingChangesBar from '@/components/PendingChangesBar.vue';
import { apiAudio, rawApi, rawJsonBody } from '@/api/client';
import { useRuntimeStore } from '@/stores/runtime';

const state = ref<any | null>(null);
const localDraft = reactive<Record<string, string>>({});
const localOriginal = reactive<Record<string, string>>({});
const clearLocalSecret = ref(false);
const gatewayOpen = ref(false);
const sampleText = ref('下午好。系统运行正常，需要我继续处理什么吗？');
const sampleStyle = ref('white');
const sampleUrl = ref('');
const player = ref<HTMLAudioElement | null>(null);
const probing = ref(false);
const saving = ref(false);
const sampleLoading = ref(false);
const runtime = useRuntimeStore();
const healthText: Record<string, [string, string]> = {
  ok: ['正常', 'ok'], degraded: ['不稳定', 'warn'], unreachable: ['无法连接', 'error'], unknown: ['未检测', ''],
};
const health = computed(() => healthText[state.value?.health.status] ?? healthText.unknown);
const localEntries = computed(() => Object.keys(localDraft).filter(key => key !== 'VOICE_TTS_API_KEY'));
const localChanges = computed(() => {
  const changes: { key: string; value?: string; clear?: boolean }[] = [];
  if (clearLocalSecret.value) changes.push({ key: 'VOICE_TTS_API_KEY', clear: true });
  else if (localDraft.VOICE_TTS_API_KEY) changes.push({ key: 'VOICE_TTS_API_KEY', value: localDraft.VOICE_TTS_API_KEY });
  for (const key of localEntries.value) if (localDraft[key] !== localOriginal[key]) changes.push({ key, value: localDraft[key] });
  return changes;
});
const dirty = computed(() => localChanges.value.length > 0);

function labelFor(key: string) {
  return key.replace(/^VOICE_TTS_/, '').split('_').map(part => part[0] + part.slice(1).toLowerCase()).join(' ');
}

function hydrate(result: any) {
  state.value = result;
  for (const [key, value] of Object.entries(result.localGateway.env)) {
    localDraft[key] = typeof value === 'string' ? value : '';
    localOriginal[key] = localDraft[key];
  }
  clearLocalSecret.value = false;
}

async function load() {
  try { hydrate(await rawApi('/tts')); }
  catch (error) { ElMessage.error(error instanceof Error ? error.message : '语音服务状态读取失败'); }
}

async function discard() {
  try {
    await ElMessageBox.confirm('将丢弃尚未保存的语音网关配置。', '放弃未保存修改？',
      { type: 'warning', confirmButtonText: '放弃修改', cancelButtonText: '继续编辑' });
  } catch { return; }
  await load();
}

async function save() {
  if (!dirty.value || runtime.restartInProgress) return;
  saving.value = true;
  try {
    const result = await rawApi<any>('/tts', { method: 'PATCH', body: rawJsonBody({ botChanges: [], localChanges: localChanges.value }) });
    hydrate(result.tts);
    runtime.updateApply(result.apply);
    ElMessage.success(result.apply.restartRequired ? '语音网关配置已保存，重启后生效。' : '语音网关配置已保存并生效。');
  } catch (error) { ElMessage.error(error instanceof Error ? error.message : '语音网关配置保存失败'); }
  finally { saving.value = false; }
}

async function probe() {
  probing.value = true;
  try {
    const result = await rawApi<any>('/tts/probe', { method: 'POST', body: '{}' });
    if (state.value) state.value.health = result.health;
    if (result.health.status === 'ok') ElMessage.success('语音服务连接正常');
    else ElMessage.warning(result.health.error || '语音服务状态异常');
  } catch (error) { ElMessage.error(error instanceof Error ? error.message : '检测失败'); }
  finally { probing.value = false; }
}

async function sample() {
  sampleLoading.value = true;
  try {
    const blob = await apiAudio('/tts/sample', { text: sampleText.value, style: sampleStyle.value });
    if (sampleUrl.value) URL.revokeObjectURL(sampleUrl.value);
    sampleUrl.value = URL.createObjectURL(blob);
    await new Promise(resolve => setTimeout(resolve));
    await player.value?.play();
  } catch (error) { ElMessage.error(error instanceof Error ? error.message : '试听失败'); }
  finally { sampleLoading.value = false; }
}

function beforeUnload(event: BeforeUnloadEvent) {
  if (!dirty.value) return;
  event.preventDefault();
  event.returnValue = '';
}
async function confirmLeave() {
  if (!dirty.value) return true;
  try {
    await ElMessageBox.confirm('语音网关仍有未保存修改。', '离开此页？',
      { type: 'warning', confirmButtonText: '放弃并离开', cancelButtonText: '继续编辑' });
    return true;
  } catch { return false; }
}
onBeforeRouteLeave(confirmLeave);
onBeforeRouteUpdate(confirmLeave);
onMounted(() => {
  void load();
  window.addEventListener('beforeunload', beforeUnload);
});
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', beforeUnload);
  if (sampleUrl.value) URL.revokeObjectURL(sampleUrl.value);
});
</script>

<template>
  <section class="voice-service">
    <header class="voice-head">
      <span class="voice-icon"><AudioLines :size="18" /></span>
      <div class="voice-title">
        <h2>语音合成服务</h2>
        <p v-if="state">
          <i class="status-dot" :class="health[1]" />{{ health[0] }}
          <template v-if="state.health.latencyMs != null"> · {{ state.health.latencyMs }} ms</template>
          <template v-if="state.health.device || state.localGateway.resolved.device"> · {{ state.health.device || state.localGateway.resolved.device }}</template>
        </p>
        <p v-else>正在读取状态…</p>
      </div>
      <el-button size="small" :loading="probing" :disabled="!state" @click="probe"><RefreshCw :size="14" />检测连接</el-button>
    </header>

    <div class="voice-sample">
      <el-input v-model="sampleText" type="textarea" :rows="2" maxlength="500" show-word-limit aria-label="试听文本" />
      <div class="voice-sample-actions">
        <el-segmented v-model="sampleStyle" :options="[{ label: '白祥', value: 'white' }, { label: '黑祥', value: 'black' }]" />
        <el-button type="primary" :loading="sampleLoading" :disabled="!state" @click="sample"><Play :size="14" />试听</el-button>
        <audio v-show="sampleUrl" ref="player" :src="sampleUrl" controls />
      </div>
    </div>

    <template v-if="state?.localGateway.manageable">
      <button type="button" class="voice-gateway-toggle" :aria-expanded="gatewayOpen" @click="gatewayOpen = !gatewayOpen">
        <ChevronRight :size="15" class="chevron" />本机语音网关
      </button>
      <div class="voice-gateway-collapse" :class="{ open: gatewayOpen }" :inert="!gatewayOpen">
        <el-form label-position="top" class="voice-gateway">
          <el-form-item label="API Key">
            <el-input v-model="localDraft.VOICE_TTS_API_KEY" type="password" show-password :disabled="clearLocalSecret"
              :placeholder="state.localGateway.secretState.VOICE_TTS_API_KEY.configured ? '已配置，留空保持原值' : '未配置'" />
            <el-checkbox v-if="state.localGateway.secretState.VOICE_TTS_API_KEY.configured" v-model="clearLocalSecret">清空</el-checkbox>
          </el-form-item>
          <el-form-item v-for="key in localEntries" :key="key" :label="labelFor(key)">
            <el-switch v-if="['VOICE_TTS_IS_HALF', 'VOICE_TTS_PARALLEL_INFER'].includes(key)" v-model="localDraft[key]" active-value="true" inactive-value="false" />
            <el-input v-else v-model="localDraft[key]" />
          </el-form-item>
        </el-form>
      </div>
    </template>

    <PendingChangesBar v-if="dirty" :saving="saving" :disabled="runtime.restartInProgress"
      save-label="保存语音网关" @discard="discard" @save="save" />
  </section>
</template>

<style scoped>
.voice-service { margin:0 0 20px; padding:16px 18px; border:1px solid var(--k-color-divider); border-radius:12px; background:var(--k-card-bg); }
.voice-head { display:flex; align-items:center; gap:12px; }
.voice-icon { display:grid; place-items:center; width:34px; height:34px; border-radius:10px; color:var(--k-color-primary); background:var(--k-color-primary-fade); }
.voice-title { flex:1; min-width:0; }
.voice-title h2 { margin:0; font-size:15px; font-weight:650; }
.voice-title p { display:flex; align-items:center; gap:6px; margin:3px 0 0; font-size:12px; color:var(--k-text-light); }
.voice-sample { margin-top:14px; }
.voice-sample-actions { display:flex; flex-wrap:wrap; align-items:center; gap:10px; margin-top:10px; }
.voice-sample-actions audio { height:34px; max-width:320px; }
.voice-gateway-toggle { display:flex; align-items:center; gap:6px; margin:14px 0 0; padding:0; border:0; background:none; color:var(--k-text-light); font:inherit; font-size:13px; cursor:pointer; }
.voice-gateway-toggle:hover { color:var(--k-text-normal); }
.voice-gateway-toggle .chevron { transition:transform var(--qq-medium) var(--qq-ease); }
.voice-gateway-toggle[aria-expanded="true"] .chevron { transform:rotate(90deg); }
.voice-gateway-collapse { display:grid; grid-template-rows:0fr; opacity:0; transition:grid-template-rows var(--qq-medium) var(--qq-ease),opacity var(--qq-medium); }
.voice-gateway-collapse.open { grid-template-rows:1fr; opacity:1; }
.voice-gateway-collapse > .voice-gateway { min-height:0; overflow:hidden; }
.voice-gateway { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:0 20px; padding-top:12px; }
.voice-service :deep(.el-button > span) { gap:6px; }
@media (max-width:760px) {
  .voice-gateway { grid-template-columns:1fr; }
  .voice-sample-actions audio { max-width:100%; }
}
</style>
