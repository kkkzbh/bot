import type { ConsoleExtensionContext } from './console-contract';
import { defineComponent, h, markRaw, type Component } from 'vue';
import { createPinia } from 'pinia';
import ConsolePage from './ConsolePage.vue';
import ConsoleNavigation from './ConsoleNavigation.vue';
import './element-styles';
import './styles/index.css';
import './styles/theme.css';
import { icons, useConfig, useColorMode } from '@koishijs/client';
import { navigation } from './navigation';
import FeaturePlugins from './pages/FeaturePluginsPage.vue';
import Overview from './pages/OverviewPage.vue';
import Logs from './pages/LogsPage.vue';
import Models from './pages/ModelsPage.vue';
import Presets from './pages/PresetsPage.vue';
import Summaries from './pages/GroupSummariesPage.vue';
import NaturalTrigger from './pages/NaturalTriggerPage.vue';
import Tts from './pages/TtsPage.vue';
import RuntimeSettings from './pages/RuntimeSettingsPage.vue';

export default (ctx: ConsoleExtensionContext) => {
  ctx.app.use(createPinia());
  ctx.theme({ id: 'qqbot-day', name: '小祥 · 晴空' });
  ctx.theme({ id: 'qqbot-night', name: '小祥 · 月夜' });
  const preferences = useConfig(true);
  const colorMode = useColorMode();
  ctx.slot({ type: 'status-left', component: ConsoleNavigation,
    disabled: () => !['qqbot-day', 'qqbot-night'].includes(preferences.value.theme[colorMode.value]),
  });
  const adoptingTheme = preferences.value.theme.light === 'default-light'
    && preferences.value.theme.dark === 'default-dark';
  if (adoptingTheme) {
    preferences.value.theme = { mode: 'light', light: 'qqbot-day', dark: 'qqbot-night' };
  }
  const components: Record<string, Component> = {
    'feature-plugins': FeaturePlugins, 'runtime-settings': RuntimeSettings, operations: Overview, logs: Logs, models: Models,
    presets: Presets, summaries: Summaries, 'natural-trigger': NaturalTrigger, tts: Tts,
  };
  for (const [index, entry] of navigation.entries()) {
    const icon = `qqbot:${entry.id}`;
    icons.register(icon, defineComponent(() => () => h(entry.icon, { size: 24, strokeWidth: 1.75 })));
    ctx.page({ id: `qqbot-${entry.id}`, path: entry.path, name: entry.title, icon, order: 300 - index,
      authority: 4,
      component: defineComponent(() => () => h(ConsolePage, {
        title: entry.title, group: entry.group,
        content: markRaw(components[entry.id]),
      })),
    });
  }
};
