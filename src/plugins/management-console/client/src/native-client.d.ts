import type { Component, ComputedRef, Ref } from 'vue';
/** Public APIs used from the installed Koishi Console client. */
export const icons: { register(name: string, component: Component): void };
export function useConfig(original?: boolean): Ref<{
  activities?: Record<string, { hidden?: boolean }>;
  theme: { mode: 'auto' | 'light' | 'dark'; light: string; dark: string };
}>;
export function useColorMode(): ComputedRef<'light' | 'dark'>;

export function useContext(): { $router: { pages: Record<string, {
  id: string; name: string; path: string; icon: string; order: number; disabled(): boolean | undefined;
}> } };

export const store: { config?: { plugins: Record<string, unknown> } };
