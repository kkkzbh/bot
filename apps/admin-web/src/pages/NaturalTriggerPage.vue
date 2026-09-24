<script setup lang="ts">
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from 'vue';
import { onBeforeRouteLeave, useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  naturalTriggerAdminResponseSchema,
  naturalTriggerConfigPutSchema,
  type NaturalTriggerAdminResponse,
} from '@contracts';
import { ApiError, api, jsonBody } from '@/api/client';
import { Check, Circle } from '@lucide/vue';
import { useRuntimeStore } from '@/stores/runtime';

type NaturalTriggerConfig = NaturalTriggerAdminResponse['config'];

const router = useRouter();
const runtime = useRuntimeStore();
const saved = ref<NaturalTriggerAdminResponse | null>(null);
const draft = ref<NaturalTriggerConfig | null>(null);
const loading = ref(false);
const activeSection = ref('basic');
const sections = [{ id: 'basic', name: '基础设置' }, { id: 'recognition', name: '识别方式' }, { id: 'protection', name: '节流保护' }];
const saving = ref(false);


const hasNaturalTriggerChanges = computed(() => Boolean(
  saved.value
  && draft.value
  && JSON.stringify(saved.value.config) !== JSON.stringify(draft.value),
));
const hasUnsavedChanges = computed(() => (
  hasNaturalTriggerChanges.value
));
const selectedGroupOptions = computed(() => {
  const options = new Map(
    (saved.value?.groupOptions ?? []).map((option) => [option.groupId, option]),
  );
  for (const groupId of draft.value?.allowedGroupIds ?? []) {
    if (!options.has(groupId)) options.set(groupId, { groupId, roomName: groupId });
  }
  return [...options.values()];
});
const decisionStatus = computed(() => {
  const binding = saved.value?.decisionBinding;
  if (!binding || binding.mode === 'disabled') return { label: '已禁用', type: 'info' as const };
  if (!binding.compatible) return { label: '不兼容', type: 'danger' as const };
  if (!binding.available) return { label: '不可用', type: 'danger' as const };
  return { label: '可用', type: 'success' as const };
});

function millisecondsToSeconds(value: number): number {
  return value / 1_000;
}

function secondsToMilliseconds(value: number | undefined): number {
  return Math.round(Number(value ?? 0) * 1_000);
}

function millisecondsToMinutes(value: number): number {
  return value / 60_000;
}

function minutesToMilliseconds(value: number | undefined): number {
  return Math.round(Number(value ?? 0) * 60_000);
}

function toPercent(value: number): number {
  return value * 100;
}

function fromPercent(value: number | undefined): number {
  return Number(value ?? 0) / 100;
}

function groupOptionLabel(option: { groupId: string; roomName: string }): string {
  return option.roomName === option.groupId
    ? option.groupId
    : `${option.roomName} · ${option.groupId}`;
}

function hydrate(value: NaturalTriggerAdminResponse): void {
  saved.value = value;
  draft.value = structuredClone(value.config);
  runtime.updateApply({
    restartRequired: value.restartRequired,
    reasons: value.reasons,
  });
}

async function load(): Promise<void> {
  if (loading.value) return;
  loading.value = true;
  try {
    const [result] = await Promise.all([
      api('/natural-trigger', naturalTriggerAdminResponseSchema),
    ]);
    hydrate(result);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '自然触发配置加载失败');
  } finally {
    loading.value = false;
  }
}

async function discardChanges(): Promise<void> {
  if (!hasUnsavedChanges.value) return;
  try {
    await ElMessageBox.confirm(
      '当前自然触发配置尚未保存。',
      '放弃变更？',
      {
        type: 'warning',
        confirmButtonText: '放弃并重新加载',
        cancelButtonText: '继续编辑',
      },
    );
    await load();
  } catch {
    // The draft remains authoritative until the user confirms.
  }
}

async function save(): Promise<void> {
  if (
    !saved.value
    || !draft.value
    || !hasUnsavedChanges.value
    || runtime.restartInProgress
  ) return;
  saving.value = true;
  try {
    if (hasNaturalTriggerChanges.value) {
      const result = await api('/natural-trigger', naturalTriggerAdminResponseSchema, {
        method: 'PUT',
        body: jsonBody(naturalTriggerConfigPutSchema, {
          expectedRevision: saved.value.savedRevision,
          config: draft.value,
        }),
      });
      hydrate(result);
    }
    ElMessage.success('自然触发配置已保存，请应用配置。');
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      try {
        await ElMessageBox.confirm(
          '服务端配置已更新，重新加载会放弃当前草稿。',
          '配置冲突',
          {
            type: 'warning',
            confirmButtonText: '重新加载',
            cancelButtonText: '保留草稿',
          },
        );
        await load();
      } catch {
        // Keep the local draft for manual recovery.
      }
      return;
    }
    ElMessage.error(error instanceof Error ? error.message : '自然触发配置保存失败');
  } finally {
    saving.value = false;
  }
}

function beforeUnload(event: BeforeUnloadEvent): void {
  if (!hasUnsavedChanges.value) return;
  event.preventDefault();
  event.returnValue = '';
}

onBeforeRouteLeave(async () => {
  if (!hasUnsavedChanges.value) return true;
  try {
    await ElMessageBox.confirm(
      '当前自然触发配置尚未保存，离开页面会丢失修改。',
      '离开自然触发？',
      {
        type: 'warning',
        confirmButtonText: '放弃并离开',
        cancelButtonText: '继续编辑',
      },
    );
    return true;
  } catch {
    return false;
  }
});

function handleSave(): void {
  void save();
}

function refreshPageWhenVisible(): void {
  if (
    document.visibilityState === 'visible'
    && !hasUnsavedChanges.value
    && !saving.value
    && !runtime.restartInProgress
  ) {
    void load();
  }
}

watch(
  () => runtime.restartGeneration,
  () => {
    if (!hasUnsavedChanges.value) void load();
  },
);

onMounted(() => {
  void load();
  window.addEventListener('admin-save', handleSave);
  window.addEventListener('beforeunload', beforeUnload);
  window.addEventListener('focus', refreshPageWhenVisible);
  document.addEventListener('visibilitychange', refreshPageWhenVisible);
});
onBeforeUnmount(() => {
  window.removeEventListener('admin-save', handleSave);
  window.removeEventListener('beforeunload', beforeUnload);
  window.removeEventListener('focus', refreshPageWhenVisible);
  document.removeEventListener('visibilitychange', refreshPageWhenVisible);
});
</script>

<template>
  <el-skeleton v-if="loading && !draft" :rows="8" animated />
  <template v-else-if="draft && saved">
    <div class="trigger-toolbar">
      <div class="qqbot-tabs" role="tablist" aria-label="自然触发设置">
        <button v-for="section in sections" :id="`trigger-tab-${section.id}`" :key="section.id" role="tab" :aria-selected="activeSection === section.id" :aria-controls="`trigger-panel-${section.id}`" @click="activeSection = section.id">{{ section.name }}</button>
      </div>
      <el-button type="primary" :disabled="!hasUnsavedChanges || runtime.restartInProgress" :loading="saving" @click="save">保存更改</el-button>
    </div>
    <Transition name="qqbot-section" mode="out-in">
      <section :id="`trigger-panel-${activeSection}`" :key="activeSection" class="qqbot-form-sheet" role="tabpanel" :aria-labelledby="`trigger-tab-${activeSection}`">
        <template v-if="activeSection === 'basic'">
          <div class="qqbot-form-row"><div><h2>参与群聊</h2><p>允许小祥根据规则参与指定群聊。</p></div><div class="qqbot-field-control"><el-switch v-model="draft.enabled" aria-label="参与群聊" /></div></div>
          <div class="qqbot-form-row"><div><h2>生效群聊</h2><p>选择或输入允许参与的群。</p></div><div class="qqbot-field-control"><el-select v-model="draft.allowedGroupIds" multiple filterable allow-create default-first-option :disabled="!draft.enabled" aria-label="生效群聊" placeholder="选择或输入群号"><el-option v-for="option in selectedGroupOptions" :key="option.groupId" :value="option.groupId" :label="groupOptionLabel(option)" /></el-select></div></div>
          <div class="qqbot-form-row"><div><h2>引用消息</h2><p>识别对小祥消息的引用。</p></div><div class="qqbot-field-control"><el-switch v-model="draft.mechanisms.quote.enabled" :disabled="!draft.enabled" aria-label="引用消息" /></div></div>
          <div class="qqbot-form-row"><div><h2>昵称与别名</h2><p>识别对小祥的称呼。</p></div><div class="qqbot-field-control"><el-switch v-model="draft.mechanisms.alias.enabled" :disabled="!draft.enabled" aria-label="启用昵称与别名" /><el-select v-model="draft.mechanisms.alias.aliases" multiple filterable allow-create default-first-option :disabled="!draft.enabled || !draft.mechanisms.alias.enabled" aria-label="昵称与别名" placeholder="输入昵称后回车" /></div></div>
          <div class="qqbot-form-row"><div><h2>群聊语音</h2><p>允许未点名的群语音进入识别流程。</p></div><div class="qqbot-field-control"><el-tag :type="saved.voiceInputEnabled ? 'success' : 'info'">{{ saved.voiceInputEnabled ? '语音输入已开启' : '语音输入已关闭' }}</el-tag><el-switch v-model="draft.voiceAdmission.enabled" :disabled="!draft.enabled" aria-label="群聊语音" /></div></div>
        </template>
        <template v-else-if="activeSection === 'recognition'">
          <div class="qqbot-form-row"><div><h2>语言规则</h2><p>根据消息内容识别适合参与的对话。</p></div><div class="qqbot-field-control"><el-switch v-model="draft.mechanisms.heuristic.enabled" :disabled="!draft.enabled" aria-label="语言规则" /></div></div>
          <div class="qqbot-form-row"><div><h2>会话焦点</h2><p>在最近互动的时间窗口内保持对话关注。</p></div><div class="qqbot-field-control"><el-input-number :model-value="millisecondsToSeconds(draft.mechanisms.focus.windowMs)" :min="0" :max="86400" :disabled="!draft.enabled || !draft.mechanisms.focus.enabled" aria-label="会话焦点窗口秒数" @update:model-value="draft.mechanisms.focus.windowMs = secondsToMilliseconds($event)" /><span>秒</span><el-switch v-model="draft.mechanisms.focus.enabled" :disabled="!draft.enabled" aria-label="会话焦点" /></div></div>
          <div class="qqbot-form-row"><div><h2>模型判断</h2><p>设置参与判断的最低置信度。</p><el-button link type="primary" @click="router.push('/intelligence/models?workload=naturalTrigger.decision')">{{ saved.decisionBinding.displayName || '配置判断模型' }}</el-button></div><div class="qqbot-field-control"><el-tag :type="decisionStatus.type">{{ decisionStatus.label }}</el-tag><el-input-number :model-value="toPercent(draft.modelDecision.minConfidence)" :min="0" :max="100" :precision="0" :disabled="!draft.enabled || saved.decisionBinding.mode === 'disabled'" aria-label="最低置信度百分比" @update:model-value="draft.modelDecision.minConfidence = fromPercent($event)" /><span>%</span></div></div>
          <div class="qqbot-form-row"><div><h2>随机参与</h2><p>在未被直接提及时，按概率参与群聊。</p></div><div class="qqbot-field-control"><el-input-number :model-value="toPercent(draft.mechanisms.random.probability)" :min="0" :max="100" :precision="1" :disabled="!draft.enabled || !draft.mechanisms.random.enabled" aria-label="随机参与概率百分比" @update:model-value="draft.mechanisms.random.probability = fromPercent($event)" /><span>%</span><el-switch v-model="draft.mechanisms.random.enabled" :disabled="!draft.enabled" aria-label="随机参与" /></div></div>
        </template>
        <template v-else>
          <div class="qqbot-form-row"><div><h2>回复间隔</h2><p>两次回复之间的最短间隔。</p></div><div class="qqbot-field-control"><el-input-number :model-value="millisecondsToSeconds(draft.pacing.minReplyIntervalMs)" :min="0" :max="3600" :disabled="!draft.enabled" aria-label="回复间隔秒数" @update:model-value="draft.pacing.minReplyIntervalMs = secondsToMilliseconds($event)" /><span>秒</span></div></div>
          <div class="qqbot-form-row"><div><h2>防刷屏</h2><p>消息过于密集时暂时停止参与。</p></div><div class="qqbot-field-control"><el-switch v-model="draft.antiSpam.enabled" :disabled="!draft.enabled" aria-label="防刷屏" /></div></div>
          <div class="qqbot-form-row"><div><h2>统计窗口</h2></div><div class="qqbot-field-control"><el-input-number :model-value="millisecondsToSeconds(draft.antiSpam.windowMs)" :min="0.001" :max="3600" :disabled="!draft.enabled || !draft.antiSpam.enabled" aria-label="统计窗口秒数" @update:model-value="draft.antiSpam.windowMs = secondsToMilliseconds($event)" /><span>秒</span></div></div>
          <div class="qqbot-form-row"><div><h2>消息阈值</h2></div><div class="qqbot-field-control"><el-input-number v-model="draft.antiSpam.threshold" :min="1" :max="10000" :precision="0" :disabled="!draft.enabled || !draft.antiSpam.enabled" aria-label="消息阈值" /><span>条</span></div></div>
          <div class="qqbot-form-row"><div><h2>忽略时长</h2></div><div class="qqbot-field-control"><el-input-number :model-value="millisecondsToMinutes(draft.antiSpam.muteMs)" :min="0" :max="1440" :disabled="!draft.enabled || !draft.antiSpam.enabled" aria-label="忽略时长分钟数" @update:model-value="draft.antiSpam.muteMs = minutesToMilliseconds($event)" /><span>分钟</span></div></div>
        </template>
      </section>
    </Transition>
    <footer class="qqbot-form-footer"><span class="qqbot-form-status" role="status"><Circle v-if="hasUnsavedChanges" :size="15" /><Check v-else :size="17" />{{ hasUnsavedChanges ? '有未保存的更改' : '所有更改已保存' }}</span><el-button v-if="hasUnsavedChanges" :disabled="saving" @click="discardChanges">放弃修改</el-button></footer>
  </template>
</template>
<style scoped>
.trigger-toolbar { display:flex; gap:24px; align-items:flex-start; }
.trigger-toolbar .qqbot-tabs { flex:1; min-width:0; }
.trigger-toolbar > .el-button { margin-top:2px; }
@media(max-width:600px) { .trigger-toolbar { flex-wrap:wrap-reverse; gap:8px; } .trigger-toolbar .qqbot-tabs { flex-basis:100%; } .trigger-toolbar > .el-button { margin-left:auto; } }
</style>
