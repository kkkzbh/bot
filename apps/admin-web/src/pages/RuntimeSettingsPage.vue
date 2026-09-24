<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { onBeforeRouteLeave } from 'vue-router';
import Schema from 'schemastery';
import { Search, Check, Circle } from '@lucide/vue';
import { ElMessage as message, ElMessageBox as messageBox } from 'element-plus';
import type { SettingsField } from '@contracts';
import { rawApi, rawJsonBody } from '@/api/client';
import { useRuntimeStore } from '@/stores/runtime';

const fields = ref<SettingsField[]>([]);
const draft = ref<Record<string, unknown>>({});
const original = ref<Record<string, unknown>>({});
const saving = ref(false);
const clearSecrets = ref<string[]>([]);
const runtime = useRuntimeStore();
const categories = ['对话', '语音', '校园服务', '原神'];
const category = ref('对话');
const search = ref('');
const showAdvanced = ref(false);
function fieldCategory(key: string) {
  if (key.startsWith('QQ_VOICE_')) return '语音';
  if (key.startsWith('GENSHIN_')) return '原神';
  if (/^(HBU_|CAMPUS_|CHAOXING_|ZYH_)/.test(key)) return '校园服务';
  return '对话';
}
const visibleFields = computed(() => fields.value.filter(field => {
  if (search.value.trim()) return field.label.includes(search.value.trim());
  return fieldCategory(field.key) === category.value && (showAdvanced.value || !/(?:_PATH|_URL|_TIMEOUT_MS|_INTERVAL_MS|_TTL_MS|_TOKEN_FILE|_APP_VERSION|_ACT_ID)$/.test(field.key));
}));
const formDraft = computed({
  get: () => Object.fromEntries(visibleFields.value.map(field => [field.label, draft.value[field.label]])),
  set: (value: Record<string, unknown>) => {
    const next = { ...draft.value };
    for (const field of visibleFields.value) next[field.label] = value[field.label];
    draft.value = next;
  },
});
const formOriginal = computed(() => Object.fromEntries(visibleFields.value.map(field => [field.label, original.value[field.label]])));
const schema = computed(() => Schema.object(Object.fromEntries(visibleFields.value.map(field => {
  let item = field.type === 'toggle' ? Schema.boolean() : field.type === 'number' ? Schema.number() : Schema.string();
  if (field.type === 'secret') item = item.role('secret');
  return [field.label, field.type === 'secret' && field.configured ? item.description('已配置，留空保持。') : item];
}))));
const changes = computed(() => fields.value.flatMap<{ key: string; value?: string; clear?: boolean }>(field => {
  const value = draft.value[field.label];
  if (field.type === 'secret' && clearSecrets.value.includes(field.key)) return [{ key: field.key, clear: true }];
  if (field.type === 'secret' && !value) return [];
  return value === original.value[field.label] ? [] : [{ key: field.key, value: String(value ?? '') }];
}));
async function load() {
  const result = await rawApi<{ fields: SettingsField[] }>('/settings/features');
  if (new Set(result.fields.map(field => field.label)).size !== result.fields.length) throw new Error('参数名称重复，无法生成配置表单。');
  fields.value = result.fields;
  draft.value = Object.fromEntries(fields.value.map(field => [field.label,
    field.type === 'toggle' ? field.value === 'true' : field.type === 'number' ? Number(field.value) : field.value ?? '',
  ]));
  original.value = { ...draft.value };
  clearSecrets.value = [];
}
async function save() {
  saving.value = true;
  try {
    const result = await rawApi<any>('/settings/features', { method: 'PATCH', body: rawJsonBody({ changes: changes.value }) });
    runtime.updateApply(result);
    await load();
    message.success('参数已保存，请应用配置。');
  } catch (error) { message.error(error instanceof Error ? error.message : String(error)); }
  finally { saving.value = false; }
}
onBeforeRouteLeave(async () => {
  if (!changes.value.length) return true;
  try { await messageBox.confirm('放弃尚未保存的参数？'); return true; } catch { return false; }
});
onMounted(() => load().catch(error => message.error(String(error))));
</script>
<template>
  <div class="parameter-toolbar">
    <el-input v-model="search" placeholder="搜索全部参数" aria-label="搜索全部参数" clearable><template #prefix><Search :size="16" /></template></el-input>
    <el-button type="primary" :disabled="!changes.length" :loading="saving" @click="save">保存更改</el-button>
  </div>
  <div class="qqbot-tabs" role="tablist" aria-label="运行参数分类">
    <button v-for="item in categories" :key="item" role="tab" :aria-selected="!search.trim() && category === item" @click="category = item; search = ''">{{ item }}</button>
  </div>
  <div class="parameter-options"><span>{{ search.trim() ? '搜索结果' : category + '设置' }}</span><el-checkbox v-model="showAdvanced" :disabled="!!search.trim()">显示进阶参数</el-checkbox></div>
  <div v-if="visibleFields.length" class="qqbot-form-sheet parameter-sheet">
    <k-form v-model="formDraft" :schema="schema" :initial="formOriginal"><template #title>{{ search.trim() ? '搜索结果' : category + '设置' }}</template></k-form>
    <div v-for="field in visibleFields.filter(field => field.type === 'secret' && field.configured)" :key="field.key" class="secret-action">
      <el-checkbox v-model="clearSecrets" :label="field.key">清空{{ field.label }}</el-checkbox>
    </div>
  </div>
  <p v-else class="parameter-empty">{{ fields.length ? '没有匹配的参数。' : '正在读取参数…' }}</p>
  <footer class="qqbot-form-footer"><span class="qqbot-form-status" role="status"><Circle v-if="changes.length" :size="15" /><Check v-else :size="17" />{{ changes.length ? '有未保存的更改' : '所有更改已保存' }}</span><span>保存后应用配置生效</span></footer>
</template>
<style scoped>
.parameter-toolbar { display:flex; justify-content:space-between; gap:20px; margin-bottom:18px; }
.parameter-toolbar > .el-input { max-width:320px; }
.parameter-options { display:flex; align-items:center; justify-content:space-between; gap:16px; color:var(--muted); font-size:12px; margin-bottom:12px; }
.parameter-sheet :deep(.k-schema-header) { display:none; }
.parameter-sheet :deep(.k-schema-item) { padding:18px 0; border-bottom:1px solid var(--line); }
.parameter-sheet :deep(.k-schema-item:last-child) { border-bottom:0; }
.parameter-sheet :deep(.k-schema-item h3) { font-size:14px; }
.parameter-sheet :deep(.k-schema-item p) { font-size:12px; color:var(--muted); }
.secret-action { padding:12px 0; border-top:1px solid var(--line); }
.parameter-empty { padding:48px; text-align:center; color:var(--muted); }
</style>
