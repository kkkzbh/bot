<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { onBeforeRouteLeave } from 'vue-router';
import Schema from 'schemastery';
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
const schema = computed(() => Schema.object(Object.fromEntries(fields.value.map(field => {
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
  <p>这些参数为插件配置中的环境变量提供值，保存后应用配置生效。</p>
  <k-form v-if="fields.length" v-model="draft" :schema="schema" :initial="original" />
  <div v-for="field in fields.filter(field => field.type === 'secret' && field.configured)" :key="field.key">
    <el-checkbox v-model="clearSecrets" :label="field.key">清空{{ field.label }}</el-checkbox>
  </div>
  <el-button type="primary" :disabled="!changes.length" :loading="saving" @click="save">保存参数</el-button>
</template>
