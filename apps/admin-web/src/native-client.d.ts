import type { Component, ComputedRef, Ref } from 'vue';
/** Public APIs used from the installed Koishi Console client. */
export const icons: { register(name: string, component: Component): void };
export function useConfig(original?: boolean): Ref<{
  theme: { mode: 'auto' | 'light' | 'dark'; light: string; dark: string };
}>;
export function useColorMode(): ComputedRef<'light' | 'dark'>;
