import { randomUUID } from 'node:crypto';
import type { Context } from 'koishi';
import { MemoryError, type MemoryProfile } from '../../types/memory.js';
import { TABLES } from './schema.js';

/** A profile revision owns every derived write made from that user's current memory. */
export async function ensureProfile(database: Context['database'], userKey: string, displayName: string, now: number): Promise<MemoryProfile> {
  const [profile] = await database.get(TABLES.profile, { userKey });
  if (profile) return profile;
  return database.create(TABLES.profile, { userKey, displayName, profile: '', dirty: true, revision: randomUUID(), updatedAt: now });
}

/** Fact changes invalidate both the displayed summary and any in-flight summary/extraction. */
export async function invalidateProfile(database: Context['database'], userKey: string, displayName: string, now: number): Promise<void> {
  const [profile] = await database.get(TABLES.profile, { userKey });
  await database.upsert(TABLES.profile, [{
    userKey, displayName: displayName || profile?.displayName || '', profile: '', relationship: '', dirty: true,
    revision: randomUUID(), updatedAt: now,
  }]);
}

export class MemorySnapshotChanged extends MemoryError {
  constructor() { super('changed', 'memory changed while the operation was running'); }
}

/** Call inside the same transaction that commits the derived result. Deletion also invalidates a revision. */
export async function assertProfileRevisions(database: Context['database'], profiles: readonly Pick<MemoryProfile, 'userKey' | 'revision'>[]): Promise<void> {
  if (!profiles.length) return;
  const current = new Map((await database.get(TABLES.profile, { userKey: profiles.map(p => p.userKey) })).map(p => [p.userKey, p.revision]));
  if (profiles.some(profile => current.get(profile.userKey) !== profile.revision)) throw new MemorySnapshotChanged();
}
