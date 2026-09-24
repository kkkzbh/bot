import type { App, Component } from 'vue';

/** Public Console extension registration contract (Koishi client 5.x). */
export interface ConsoleExtensionContext {
  app: App;
  slot(options: { type: string; component: Component; disabled?: () => boolean }): () => void;
  theme(options: { id: string; name: string }): () => void;
  page(options: {
    id: string;
    path: string;
    name: string;
    authority: number;
    icon: string;
    order: number;
    component: Component;
  }): () => void;
}
