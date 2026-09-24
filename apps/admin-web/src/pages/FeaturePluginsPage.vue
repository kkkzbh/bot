<script setup lang="ts">
import { computed, ref } from 'vue';
import { store } from '@koishijs/client';
import { Search, ArrowUpRight } from '@lucide/vue';
import { featurePlugins, listConfiguredPlugins } from '../plugin-directory';
const search = ref('');
const category = ref('全部');
const categories = ['全部', ...new Set(featurePlugins.map(item => item.group))];
const configured = computed(() => store.config ? listConfiguredPlugins(store.config.plugins) : []);
const features = computed(() => featurePlugins.filter(item => (category.value === '全部' || item.group === category.value)
  && `${item.title}${item.description}${item.settings}`.includes(search.value.trim())).map(item => ({
    ...item, instances: configured.value.filter(instance => instance.name === item.name),
  })));
</script>
<template>
  <div class="feature-toolbar">
    <el-input v-model="search" aria-label="搜索功能插件" placeholder="搜索功能插件" clearable><template #prefix><Search :size="16" /></template></el-input>
    <router-link to="/plugins/">全部插件配置 <ArrowUpRight :size="15" /></router-link>
  </div>
  <div class="qqbot-tabs" role="tablist" aria-label="功能分类"><button v-for="item in categories" :key="item" role="tab" :aria-selected="category === item" @click="category = item">{{ item }}</button></div>
  <p class="feature-note">配置状态来自原生控制台；账号登录和任务执行状态请在对应功能中查询。</p>
  <p v-if="!store.config" role="status">正在读取插件配置…</p>
  <div v-else class="feature-list">
    <section v-for="item in features" :key="item.name" class="feature-row">
      <div><h2>{{ item.title }}</h2><p>{{ item.description }}</p><p class="feature-settings">{{ item.settings }}</p></div>
      <div class="feature-actions">
        <span v-if="!item.instances.length" class="feature-state">未配置</span>
        <div v-for="(instance, index) in item.instances" :key="instance.id" class="feature-instance">
          <span class="feature-state" :class="{ enabled: instance.enabled }">{{ instance.enabled ? '配置已启用' : '配置已停用' }}</span>
          <router-link v-if="instance.id" :to="'/plugins/' + encodeURIComponent(instance.id)">配置{{ item.instances.length > 1 ? ' ' + (index + 1) : '' }} <ArrowUpRight :size="15" /></router-link>
        </div>
      </div>
    </section>
    <p v-if="!features.length" class="feature-empty">没有匹配的功能。</p>
  </div>
  <div class="feature-footer"><router-link to="/qqbot-operations">查看运行异常</router-link><router-link to="/runtime/logs">查看服务日志</router-link></div>
</template>
<style scoped>
.feature-toolbar { display:flex; align-items:center; justify-content:space-between; gap:16px; }
.feature-toolbar .el-input { max-width:320px; }
a { color:var(--accent); text-decoration:none; display:inline-flex; align-items:center; gap:4px; white-space:nowrap; font-size:13px; }
a:hover { text-decoration:underline; }
.qqbot-tabs { margin-top:12px; }
.feature-note { font-size:12px; color:var(--muted); line-height:1.7; margin:12px 0; }
.feature-list { border-top:1px solid var(--line); }
.feature-row { display:flex; align-items:center; justify-content:space-between; gap:20px; padding:18px 0; border-bottom:1px solid var(--line); }
h2 { font-size:14px; margin:0 0 6px; } p { font-size:13px; margin:0; color:var(--muted); line-height:1.7; }
.feature-settings { font-size:12px; margin-top:4px; }
.feature-actions { flex:none; } .feature-instance { display:flex; align-items:center; gap:20px; padding:4px 0; }
.feature-state { font-size:12px; color:var(--muted); } .feature-state.enabled { color:var(--accent); }
.feature-footer { display:flex; gap:20px; padding:18px 0; } .feature-empty { padding:24px 0; }
@media(max-width:600px) { .feature-row { align-items:flex-start; flex-direction:column; gap:10px; } .feature-toolbar { flex-wrap:wrap; } .feature-toolbar .el-input { max-width:none; } }
</style>
