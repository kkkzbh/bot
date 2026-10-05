import type { Computed } from 'koishi';

/** A Koishi plugin filter admitting private chats and the listed groups. */
export function featureFilter(groups: string[]): Computed<boolean>;
export function migrateFeatureCommands(source: string): string;
