import type { Computed } from 'koishi';

const direct = { $eq: [{ $: 'isDirect' }, true] };

/** The koishi.yml `$filter` that admits private chats plus the listed groups, as operators configure feature plugins. */
export function featureFilter(groups: string[]): Computed<boolean> {
  return (groups.length ? { $or: [direct, { $in: [{ $: 'guildId' }, groups] }] } : direct) as unknown as Computed<boolean>;
}
