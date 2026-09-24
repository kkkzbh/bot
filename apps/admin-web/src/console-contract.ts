import type { App, Component } from 'vue';
import type { Router } from 'vue-router';

/** Public Console extension registration contract (Koishi client 5.x). */
export interface ConsoleExtensionContext {
  app: App;
  $router: { router: Router };
  on(event: 'activity', listener: (activity: { id: string }) => boolean | undefined): () => void;
  slot(options: { type: string; component: Component; order?: number; disabled?: () => boolean }): () => void;
  theme(options: { id: string; name: string }): () => void;
  page(options: {
    id: string;
    path: string;
    name: string;
    authority: number;
    icon: string;
    order: number;
    component: Component;
    disabled?: () => boolean;
  }): () => void;
}
