import type { App, Component } from 'vue';

/** Public Console extension registration contract (Koishi client 5.x). */
export interface ConsoleExtensionContext {
  app: App;
  page(options: {
    id: string;
    path: string;
    name: string;
    authority: number;
    component: Component;
  }): () => void;
}
