import { Context } from 'koishi';
import { resolve } from 'node:path';
import type {} from '@koishijs/plugin-console';

export const name = 'management-console';
export const inject = ['console'] as const;
export function apply(ctx: Context): void {
  ctx.console.addEntry(resolve(__dirname, '../../console'));
}
