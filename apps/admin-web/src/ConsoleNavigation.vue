<script setup lang="ts">
import { computed } from 'vue';
import { useContext, useConfig } from '@koishijs/client';
import { Sparkles } from '@lucide/vue';
import { navigation, navigationGroups } from './navigation';

const ctx = useContext();
const preferences = useConfig();
const groups = computed(() => {
  const pages = Object.values(ctx.$router.pages).filter(page =>
    !page.disabled() && !preferences.value.activities?.[page.id]?.hidden);
  const customIds = new Set(navigation.map(item => `qqbot-${item.id}`));
  return [
    ...navigationGroups.map(name => ({ name, pages: navigation
      .filter(item => item.group === name)
      .flatMap(item => pages.filter(page => page.id === `qqbot-${item.id}`)) })),
    { name: '控制台', pages: pages.filter(page => !customIds.has(page.id)).sort((a, b) => b.order - a.order) },
  ].filter(group => group.pages.length);
});
</script>
<template>
  <Teleport to="body">
    <aside class="qqbot-global-navigation">
      <div class="qqbot-navigation">
        <router-link to="/qqbot-operations" class="qqbot-brand"><Sparkles :size="22" /><span>小祥<small>管理控制台</small></span></router-link>
        <nav aria-label="管理功能">
          <section v-for="group in groups" :key="group.name" class="nav-group">
            <h2>{{ group.name }}</h2>
            <k-activity-link v-for="page in group.pages" :id="page.id" :key="page.id" class="nav-entry">
              <k-icon :name="page.icon" /><span>{{ page.name }}</span>
            </k-activity-link>
          </section>
        </nav>
        <div class="qqbot-nav-footer"><span class="brand-star">✦</span><span>小祥的工作空间</span></div>
      </div>
    </aside>
  </Teleport>
</template>
