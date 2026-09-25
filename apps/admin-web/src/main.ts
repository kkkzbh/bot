import type { ConsoleExtensionContext } from './console-contract';
import { defineComponent, h, markRaw, ref, type Component } from 'vue';
import { createPinia } from 'pinia';
import ConsolePage from './ConsolePage.vue';
import ConsoleNavigation from './ConsoleNavigation.vue';
import './element-styles';
import './styles/index.css';
import './styles/theme.css';
import './styles/sandbox.css';
import { icons, useConfig, useColorMode } from '@koishijs/client';
import { hiddenPages, homePath, navigation, type NavigationId } from './navigation';
import { rawApi } from './api/client';
import Home from './pages/HomePage.vue';
import Operations from './pages/StatusPage.vue';
import VoiceServicePanel from './components/VoiceServicePanel.vue';
import Models from './pages/ModelsPage.vue';
import Persona from './pages/PersonaPage.vue';
import Summaries from './pages/GroupSummariesPage.vue';

export default (ctx: ConsoleExtensionContext) => {
  ctx.app.use(createPinia());
  ctx.theme({ id: 'qqbot-day', name: '小祥 · 晴空' });
  ctx.theme({ id: 'qqbot-night', name: '小祥 · 月夜' });
  const preferences = useConfig(true);
  const colorMode = useColorMode();
  const themed = () => ['qqbot-day', 'qqbot-night'].includes(preferences.value.theme[colorMode.value]);
  ctx.slot({ type: 'status-left', component: ConsoleNavigation, disabled: () => !themed() });
  const adoptingTheme = preferences.value.theme.light === 'default-light'
    && preferences.value.theme.dark === 'default-dark';
  if (adoptingTheme) {
    preferences.value.theme = { mode: 'light', light: 'qqbot-day', dark: 'qqbot-night' };
  }

  // Voice diagnostics live on the voice plugin's own configuration page.
  ctx.slot({ type: 'plugin-details', component: VoiceServicePanel, order: 1000,
    disabled: () => ctx.$router.router.currentRoute.value.path !== '/plugins/voice' });

  // The console home replaces Koishi's welcome page.
  ctx.on('activity', activity => themed() && hiddenPages.has(activity.id) ? true : undefined);
  const { router } = ctx.$router;
  // Koishi parks unresolved deep links on "/" until their page registers; leave those redirects alone.
  const toHome = (to: { path: string; redirectedFrom?: unknown }) => to.path === '/' && !to.redirectedFrom && themed();
  router.beforeEach(to => toHome(to) ? homePath : undefined);

  // Group summaries are listed only while their plugin is loaded.
  const summariesAvailable = ref(false);
  void rawApi('/group-summaries').then(() => { summariesAvailable.value = true; }, () => {});

  const components: Record<NavigationId, Component> = {
    overview: Home, operations: Operations, models: Models, presets: Persona, summaries: Summaries,
  };
  for (const [index, entry] of navigation.entries()) {
    const icon = `qqbot:${entry.id}`;
    icons.register(icon, defineComponent(() => () => h(entry.icon, { size: 24, strokeWidth: 1.75 })));
    ctx.page({ id: `qqbot-${entry.id}`, path: entry.path, name: entry.title, icon, order: 300 - index,
      authority: 4,
      disabled: entry.id === 'summaries' ? () => !summariesAvailable.value : undefined,
      component: defineComponent(() => () => h(ConsolePage, {
        title: entry.title, home: entry.id === 'overview',
        content: markRaw(components[entry.id]),
      })),
    });
  }
  // The console may finish its initial navigation before this extension loads.
  void router.isReady().then(() => {
    if (toHome(router.currentRoute.value)) void router.replace(homePath);
  });
};
