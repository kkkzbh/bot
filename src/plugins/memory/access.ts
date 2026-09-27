import type { MemorySensitivity } from '../../types/memory.js';

/** Who is asking, and where the answer will be seen. */
export interface MemoryAccess {
  conversationKey: string;
  isDirect: boolean;
  requesterKey: string;
  /** The requester allowed their private chat to surface in groups. */
  privateOpen: boolean;
}

/** content: usable as is; withheld: only a dated placeholder; hidden: not mentioned at all. */
export type MemoryVisibility = 'content' | 'withheld' | 'hidden';

export interface MemoryItemScope {
  sensitivity: MemorySensitivity;
  /** The conversation the item came from. */
  conversationKey: string;
  /** The users the item is about. */
  ownerKeys: readonly string[];
}

/**
 * Anything said in this conversation stays usable here. Elsewhere, open items are usable; private and
 * sensitive items reach only their owner, in full in private chat and as a placeholder in groups unless
 * the owner opened their private chat, which never covers sensitive items.
 */
export function memoryVisibility(item: MemoryItemScope, access: MemoryAccess): MemoryVisibility {
  if (item.conversationKey === access.conversationKey) return 'content';
  if (item.sensitivity === 'open') return 'content';
  if (!item.ownerKeys.includes(access.requesterKey)) return 'hidden';
  if (access.isDirect) return 'content';
  return item.sensitivity === 'private' && access.privateOpen ? 'content' : 'withheld';
}

export function conversationLabel(conversationKey: string, access: Pick<MemoryAccess, 'conversationKey'>): string {
  if (conversationKey === access.conversationKey) return '当前会话';
  const [, , scope, id] = conversationKey.split(':');
  return scope === 'private' ? '私聊' : `群 ${id}`;
}
