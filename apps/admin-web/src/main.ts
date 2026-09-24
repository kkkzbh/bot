import type { ConsoleExtensionContext } from './console-contract';
import { defineComponent, h, markRaw, type Component } from 'vue';
import { createPinia } from 'pinia';
import ConsolePage from './ConsolePage.vue';
import './element-styles';
import './styles/index.css';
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
  const pages: Array<[string, string, string, Component]> = [
    ['runtime-settings', '/qqbot-settings', '运行参数', RuntimeSettings],
    ['operations', '/qqbot-operations', 'QQBot 运维', Overview],
    ['logs', '/runtime/logs', '服务日志', Logs],
    ['models', '/intelligence/models', '模型连接', Models],
    ['presets', '/intelligence/context-presets', '上下文', Presets],
    ['summaries', '/intelligence/group-summaries', '群聊总结', Summaries],
    ['natural-trigger', '/intelligence/natural-trigger', '自然触发', NaturalTrigger],
    ['tts', '/extensions/tts', '语音服务', Tts],
  ];
  for (const [id, path, title, component] of pages) {
    ctx.page({ id: `qqbot-${id}`, path, name: title, authority: 4,
      component: defineComponent(() => () => h(ConsolePage, { title, content: markRaw(component) })),
    });
  }
};
