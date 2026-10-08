import type { Context } from 'koishi';
import {
  NTE_ACTIVE_CHALLENGE_STATUSES,
  type NteAccount,
  type NteBindChallenge,
  type NteBinding,
  type NteChallengeStatus,
  type NteSignAttempt,
} from './models.js';

type Database = Context['database'];
const transactions = new WeakMap<Database, Promise<unknown>>();

/** Account changes and notification cursors share the same SQLite transaction owner. */
export function nteTransaction<T>(database: Database, operation: (database: Database) => Promise<T>): Promise<T> {
  const run = (transactions.get(database) ?? Promise.resolve()).then(async () => {
    // Minato starts its driver transaction lazily. Keep the callback result explicitly so
    // a rejection before the first database statement is preserved as well.
    let result!: Promise<T>;
    await database.withTransaction(transaction => {
      result = Promise.resolve().then(() => operation(transaction));
      return result.then(() => undefined);
    });
    return result;
  });
  transactions.set(database, run.then(() => undefined, () => undefined));
  return run;
}

export interface NteFailureDiagnostics {
  phase: string;
  status: number | null;
  code: string | null;
}

export function ensureNteTables(ctx: Context): void {
  ctx.model.extend('nte_bind_challenge', {
    id: 'unsigned',
    tokenHash: 'string',
    ownerKey: 'string',
    status: 'string',
    deviceId: 'string',
    phoneHash: { type: 'string', nullable: true },
    smsSendCount: 'unsigned',
    smsSentAt: { type: 'double', nullable: true },
    loginAttemptId: { type: 'string', nullable: true },
    loginFailures: 'unsigned',
    pendingCipher: { type: 'text', nullable: true },
    pendingMeta: { type: 'text', nullable: true },
    rolesJson: { type: 'text', nullable: true },
    selectedRoleId: { type: 'string', nullable: true },
    confirmCodeHash: { type: 'string', nullable: true },
    confirmFailures: 'unsigned',
    failurePhase: { type: 'string', nullable: true },
    failureStatus: { type: 'integer', nullable: true },
    failureCode: { type: 'string', nullable: true },
    expiresAt: 'double',
    createdAt: 'double',
    updatedAt: 'double',
  }, {
    autoInc: true,
    unique: ['tokenHash'],
    indexes: [['ownerKey', 'status'], ['expiresAt']],
  });

  ctx.model.extend('nte_sms_send', {
    id: 'unsigned',
    phoneHash: 'string',
    challengeId: 'unsigned',
    sentAt: 'double',
  }, {
    autoInc: true,
    indexes: [['phoneHash', 'sentAt']],
  });

  ctx.model.extend('nte_account', {
    id: 'unsigned',
    centerUid: 'string',
    credentialCipher: 'text',
    credentialMeta: 'text',
    loginCredentialCipher: { type: 'text', nullable: true },
    loginCredentialMeta: { type: 'text', nullable: true },
    kekId: 'string',
    version: 'unsigned',
    accessIssuedAt: 'double',
    rolesJson: 'text',
    reauthRequiredAt: { type: 'double', nullable: true },
    failurePhase: { type: 'string', nullable: true },
    failureStatus: { type: 'integer', nullable: true },
    failureCode: { type: 'string', nullable: true },
    failureAt: { type: 'double', nullable: true },
    createdAt: 'double',
    updatedAt: 'double',
  }, {
    autoInc: true,
    unique: ['centerUid'],
  });

  ctx.model.extend('nte_binding', {
    id: 'unsigned',
    ownerKey: 'string',
    centerUid: 'string',
    roleId: 'string',
    createdAt: 'double',
    updatedAt: 'double',
  }, {
    autoInc: true,
    unique: ['ownerKey'],
    indexes: [['centerUid']],
  });

  ctx.model.extend('nte_sign_attempt', {
    id: 'unsigned',
    ownerKey: 'string',
    centerUid: 'string',
    roleId: 'string',
    kind: 'string',
    signDate: 'string',
    status: 'string',
    phase: { type: 'string', nullable: true },
    httpStatus: { type: 'integer', nullable: true },
    providerCode: { type: 'string', nullable: true },
    createdAt: 'double',
  }, {
    autoInc: true,
    indexes: [['ownerKey', 'signDate'], ['createdAt']],
  });
}

/**
 * Serializes every NTE state change inside this process and commits each change set in one
 * database transaction. The SQLite driver evaluates conditional updates as a read followed by
 * a write, so serialization is what makes the status checks in the operations reliable.
 */
export class NteStore {
  readonly read: NteStoreOperations;

  constructor(private readonly database: Database) {
    this.read = new NteStoreOperations(database);
  }

  exclusive<T>(operation: (tx: NteStoreOperations) => Promise<T>): Promise<T> {
    return nteTransaction(this.database, database => operation(new NteStoreOperations(database)));
  }
}

export class NteStoreOperations {
  constructor(private readonly database: Database) {}

  async challengeByTokenHash(tokenHash: string): Promise<NteBindChallenge | null> {
    const [row] = await this.database.get('nte_bind_challenge', { tokenHash });
    return row ?? null;
  }

  async challengeById(id: number): Promise<NteBindChallenge | null> {
    const [row] = await this.database.get('nte_bind_challenge', { id });
    return row ?? null;
  }

  async latestOwnerChallenge(ownerKey: string, status: NteChallengeStatus): Promise<NteBindChallenge | null> {
    const rows = await this.database.get('nte_bind_challenge', { ownerKey, status }, { sort: { id: 'desc' }, limit: 1 });
    return rows[0] ?? null;
  }

  async createChallenge(row: Pick<NteBindChallenge, 'tokenHash' | 'ownerKey' | 'deviceId' | 'expiresAt'>, now: number): Promise<NteBindChallenge> {
    return this.database.create('nte_bind_challenge', {
      ...row,
      status: 'created',
      phoneHash: null,
      smsSendCount: 0,
      smsSentAt: null,
      loginAttemptId: null,
      loginFailures: 0,
      pendingCipher: null,
      pendingMeta: null,
      rolesJson: null,
      selectedRoleId: null,
      confirmCodeHash: null,
      confirmFailures: 0,
      failurePhase: null,
      failureStatus: null,
      failureCode: null,
      createdAt: now,
      updatedAt: now,
    });
  }

  async updateChallenge(id: number, patch: Partial<Omit<NteBindChallenge, 'id'>>, now: number): Promise<void> {
    await this.database.set('nte_bind_challenge', { id }, { ...patch, updatedAt: now });
  }

  /** Ends a challenge and erases every pending secret and login artifact it holds. */
  async finishChallenge(id: number, status: Extract<NteChallengeStatus, 'confirmed' | 'cancelled' | 'expired' | 'failed'>, now: number): Promise<void> {
    await this.database.set('nte_bind_challenge', { id }, finishedChallengePatch(status, now));
  }

  async cancelOwnerChallenges(ownerKey: string, now: number): Promise<void> {
    await this.database.set('nte_bind_challenge', { ownerKey, $or: activeStatusQuery() }, finishedChallengePatch('cancelled', now));
  }

  async expireChallenges(now: number): Promise<void> {
    await this.database.set('nte_bind_challenge', {
      $or: activeStatusQuery(),
      expiresAt: { $lte: now },
    }, finishedChallengePatch('expired', now));
  }

  async pruneHistory(now: number): Promise<void> {
    await this.database.remove('nte_bind_challenge', { expiresAt: { $lt: now - 86_400_000 } });
    await this.database.remove('nte_sms_send', { sentAt: { $lt: now - 3_600_000 } });
    await this.database.remove('nte_sign_attempt', { createdAt: { $lt: now - 90 * 86_400_000 } });
  }

  async recordChallengeFailure(id: number, failure: NteFailureDiagnostics, now: number): Promise<void> {
    await this.database.set('nte_bind_challenge', { id }, {
      failurePhase: failure.phase,
      failureStatus: failure.status,
      failureCode: failure.code,
      updatedAt: now,
    });
  }

  async smsSendsSince(phoneHash: string, since: number): Promise<number[]> {
    const rows = await this.database.get('nte_sms_send', { phoneHash, sentAt: { $gt: since } }, ['sentAt']);
    return rows.map((row) => row.sentAt);
  }

  async recordSmsSend(phoneHash: string, challengeId: number, sentAt: number): Promise<void> {
    await this.database.create('nte_sms_send', { phoneHash, challengeId, sentAt });
  }

  async pruneSmsSends(before: number): Promise<void> {
    await this.database.remove('nte_sms_send', { sentAt: { $lte: before } });
  }

  async account(centerUid: string): Promise<NteAccount | null> {
    const [row] = await this.database.get('nte_account', { centerUid });
    return row ?? null;
  }

  /** Stores a fresh login, replacing any earlier credential for the same account. */
  async putAccountCredential(
    centerUid: string,
    credential: Pick<NteAccount, 'credentialCipher' | 'credentialMeta' | 'loginCredentialCipher' | 'loginCredentialMeta' | 'kekId' | 'accessIssuedAt' | 'rolesJson'>,
    now: number,
  ): Promise<void> {
    const existing = await this.account(centerUid);
    const reset = { reauthRequiredAt: null, failurePhase: null, failureStatus: null, failureCode: null, failureAt: null };
    if (existing) {
      await this.database.set('nte_account', { id: existing.id }, { ...credential, ...reset, version: existing.version + 1, updatedAt: now });
      return;
    }
    await this.database.create('nte_account', { centerUid, ...credential, ...reset, version: 1, createdAt: now, updatedAt: now });
  }

  /** Persists rotated tokens only if the credential is still the one the refresh started from. */
  async rotateAccountCredential(
    seen: Pick<NteAccount, 'centerUid' | 'version' | 'credentialCipher'>,
    credential: Pick<NteAccount, 'credentialCipher' | 'credentialMeta' | 'accessIssuedAt'>,
    now: number,
  ): Promise<boolean> {
    const current = await this.account(seen.centerUid);
    if (!current || current.version !== seen.version || current.credentialCipher !== seen.credentialCipher) return false;
    await this.database.set('nte_account', { id: current.id }, {
      ...credential, version: current.version + 1, updatedAt: now,
      reauthRequiredAt: null, failurePhase: null, failureStatus: null, failureCode: null, failureAt: null,
    });
    return true;
  }

  async updateAccountRoles(centerUid: string, rolesJson: string, now: number): Promise<void> {
    await this.database.set('nte_account', { centerUid }, { rolesJson, updatedAt: now });
  }

  async markAccountReauthRequired(seen: Pick<NteAccount, 'centerUid' | 'version'>, failure: NteFailureDiagnostics, now: number): Promise<void> {
    await this.database.set('nte_account', { centerUid: seen.centerUid, version: seen.version }, {
      reauthRequiredAt: now,
      failurePhase: failure.phase,
      failureStatus: failure.status,
      failureCode: failure.code,
      failureAt: now,
      updatedAt: now,
    });
  }

  async recordAccountFailure(centerUid: string, failure: NteFailureDiagnostics, now: number): Promise<void> {
    await this.database.set('nte_account', { centerUid }, {
      failurePhase: failure.phase,
      failureStatus: failure.status,
      failureCode: failure.code,
      failureAt: now,
    });
  }

  async removeAccount(centerUid: string): Promise<void> {
    await this.database.remove('nte_account', { centerUid });
  }

  async binding(ownerKey: string): Promise<NteBinding | null> {
    const [row] = await this.database.get('nte_binding', { ownerKey });
    return row ?? null;
  }

  async bindingCount(centerUid: string): Promise<number> {
    return (await this.database.get('nte_binding', { centerUid }, ['id'])).length;
  }

  async putBinding(ownerKey: string, centerUid: string, roleId: string, now: number): Promise<void> {
    const existing = await this.binding(ownerKey);
    if (existing) {
      await this.database.set('nte_binding', { id: existing.id }, { centerUid, roleId, updatedAt: now });
      return;
    }
    await this.database.create('nte_binding', { ownerKey, centerUid, roleId, createdAt: now, updatedAt: now });
  }

  async setBindingRole(ownerKey: string, centerUid: string, roleId: string, now: number): Promise<boolean> {
    const existing = await this.binding(ownerKey);
    if (!existing || existing.centerUid !== centerUid) return false;
    await this.database.set('nte_binding', { id: existing.id }, { roleId, updatedAt: now });
    return true;
  }

  async removeBinding(ownerKey: string): Promise<void> {
    await this.database.remove('nte_binding', { ownerKey });
  }

  async recordSignAttempt(row: Omit<NteSignAttempt, 'id'>): Promise<void> {
    await this.database.create('nte_sign_attempt', row);
  }
}

function activeStatusQuery(): { status: NteChallengeStatus }[] {
  return NTE_ACTIVE_CHALLENGE_STATUSES.map((status) => ({ status }));
}

function finishedChallengePatch(status: NteChallengeStatus, now: number): Partial<NteBindChallenge> {
  return {
    status,
    loginAttemptId: null,
    pendingCipher: null,
    pendingMeta: null,
    rolesJson: null,
    selectedRoleId: null,
    confirmCodeHash: null,
    updatedAt: now,
  };
}
