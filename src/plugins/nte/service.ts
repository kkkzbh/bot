import { createHmac, randomUUID } from 'node:crypto';
import type { Context } from 'koishi';
import {
  constantTimeEqualHex,
  createConfirmCode,
  createRandomToken,
  decryptEnvelopeJson,
  encryptEnvelopeJson,
  loadOrCreateKek,
  sha256Hex,
  type CredentialKek,
} from '../../shared/credential-crypto.js';
import { NteClient, NteProviderError, type NteAuth, type NteLaohuAccount, type NteProviderPhase, type NteTokens } from './client.js';
import type {
  NteAccountInfo,
  NteBindingState,
  NteQueryKind,
  NteQueryResult,
  NteRole,
  NteSignResult,
} from './contracts.js';
import {
  NTE_ACTIVE_CHALLENGE_STATUSES,
  type NteAccount,
  type NteBindChallenge,
  type NteCredentialPayload,
  type NtePendingLogin,
  type NteSignKind,
} from './models.js';
import { ensureNteTables, NteStore, type NteFailureDiagnostics, type NteStoreOperations } from './store.js';

/** Upstream access tokens are reused for this long before a refresh, following the reference client's session cache. */
export const NTE_ACCESS_TOKEN_TTL_MS = 60 * 60 * 1000;
export const NTE_SMS_RESEND_INTERVAL_MS = 60 * 1000;
export const NTE_SMS_MAX_PER_CHALLENGE = 3;
export const NTE_SMS_PHONE_WINDOW_MS = 60 * 60 * 1000;
export const NTE_SMS_MAX_PER_PHONE_WINDOW = 5;
export const NTE_LOGIN_MAX_FAILURES = 5;
export const NTE_CONFIRM_MAX_FAILURES = 5;

const OWNER_KEY_PATTERN = /^[a-z][\w-]*:[^\s:][^\s]*$/;
const PHONE_PATTERN = /^1\d{10}$/;
const SMS_CODE_PATTERN = /^\d{4,8}$/;
const CONFIRM_CODE_PATTERN = /^\d{6}$/;
const REAUTH_MESSAGE = '异环登录已失效，请发送“异环绑定”重新授权。';

export type NteUserErrorReason =
  | 'disposed'
  | 'invalid_owner'
  | 'binding_not_found'
  | 'binding_expired'
  | 'invalid_state'
  | 'invalid_phone'
  | 'invalid_sms_code'
  | 'phone_mismatch'
  | 'sms_cooldown'
  | 'sms_limit'
  | 'login_in_progress'
  | 'no_roles'
  | 'role_not_found'
  | 'no_pending_confirmation'
  | 'invalid_confirm_code'
  | 'confirm_mismatch'
  | 'confirm_locked'
  | 'not_bound'
  | 'reauth_required';

/** A failure caused by the user's request or binding state; the message is safe to show as-is. */
export class NteUserError extends Error {
  constructor(readonly reason: NteUserErrorReason, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'NteUserError';
  }
}

/** A terminal authorization failure retains diagnostics for both sign records and scheduled notifications. */
export class NteReauthRequiredError extends NteUserError {
  readonly phase: string;
  readonly status: number | null;
  readonly code: string | null;

  constructor(failure: NteFailureDiagnostics) {
    const details = [failure.status === null ? '' : `HTTP ${failure.status}`, failure.code === null ? '' : `上游代码 ${failure.code}`].filter(Boolean);
    super('reauth_required', `${REAUTH_MESSAGE}${details.length ? `（${details.join('，')}）` : ''}`);
    this.phase = failure.phase;
    this.status = failure.status;
    this.code = failure.code;
  }
}

export interface NteServiceOptions {
  publicBaseUrl: string;
  bindPath: string;
  kekPath: string;
  appVersion: string;
  bindTtlMs: number;
  requestIntervalMs: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

interface OwnerContext {
  ownerKey: string;
  centerUid: string;
  role: NteRole;
  roles: NteRole[];
}

type ConfirmOutcome =
  | { kind: 'confirmed'; info: NteAccountInfo }
  | { kind: 'error'; error: NteUserError };

export class NteService {
  private readonly store: NteStore;
  private readonly client: NteClient;
  private readonly kek: CredentialKek;
  private readonly hmacKey: Buffer;
  private readonly now: () => number;
  private readonly logger: ReturnType<Context['logger']>;
  private readonly refreshing = new Map<string, Promise<NteAuth>>();
  private readonly inflight = new Set<Promise<unknown>>();
  private disposed = false;

  constructor(ctx: Context, private readonly options: NteServiceOptions) {
    ensureNteTables(ctx);
    this.store = new NteStore(ctx.database);
    this.now = options.now ?? Date.now;
    this.client = new NteClient({
      appVersion: options.appVersion,
      requestIntervalMs: options.requestIntervalMs,
      fetchImpl: options.fetchImpl,
      now: this.now,
    });
    this.kek = loadOrCreateKek(options.kekPath);
    this.hmacKey = createHmac('sha256', this.kek.key).update('nte:lookup-hmac:v1').digest();
    this.logger = ctx.logger('nte');
  }

  startBinding(ownerKey: string): Promise<{ url: string; expiresAt: number }> {
    return this.track(async () => {
      assertOwnerKey(ownerKey);
      const token = createRandomToken();
      const now = this.now();
      const expiresAt = now + this.options.bindTtlMs;
      await this.store.exclusive(async (tx) => {
        await this.expireStale(tx, now);
        await tx.cancelOwnerChallenges(ownerKey, now);
        await tx.createChallenge({ tokenHash: sha256Hex(token), ownerKey, deviceId: NteClient.createDeviceId(), expiresAt }, now);
      });
      const base = this.options.publicBaseUrl.replace(/\/+$/, '');
      return { url: `${base}${this.options.bindPath}?token=${encodeURIComponent(token)}`, expiresAt };
    });
  }

  maintain(): Promise<void> {
    return this.track(() => this.store.exclusive(async tx => {
      const now = this.now();
      await tx.expireChallenges(now);
      await tx.pruneHistory(now);
    }));
  }

  bindingState(token: string): Promise<NteBindingState> {
    return this.track(async () => {
      const challenge = await this.store.exclusive(async (tx) => {
        await this.expireStale(tx, this.now());
        return tx.challengeByTokenHash(sha256Hex(token));
      });
      if (!challenge) throw new NteUserError('binding_not_found', '绑定链接无效，请在 QQ 中重新发送“异环绑定”。');
      return bindingState(challenge);
    });
  }

  sendSms(token: string, phone: string): Promise<void> {
    return this.track(async () => {
      if (!PHONE_PATTERN.test(phone)) throw new NteUserError('invalid_phone', '请输入 11 位中国大陆手机号。');
      const phoneHash = this.lookupHash(`phone:${phone}`);
      const challenge = await this.store.exclusive(async (tx) => {
        const now = this.now();
        const row = await this.activeChallenge(tx, token, now);
        if (row.status !== 'created' && row.status !== 'sms_sent') throw invalidState();
        if (row.loginAttemptId) throw new NteUserError('login_in_progress', '正在登录，请稍候。');
        if (row.phoneHash && row.phoneHash !== phoneHash) {
          throw new NteUserError('phone_mismatch', '本次绑定已向另一个手机号发送验证码，请使用同一手机号或重新发起绑定。');
        }
        if (row.smsSendCount >= NTE_SMS_MAX_PER_CHALLENGE) {
          throw new NteUserError('sms_limit', '本次绑定的验证码发送次数已用完，请重新发起绑定。');
        }
        await tx.pruneSmsSends(now - NTE_SMS_PHONE_WINDOW_MS);
        const phoneSends = await tx.smsSendsSince(phoneHash, now - NTE_SMS_PHONE_WINDOW_MS);
        const lastSentAt = Math.max(row.smsSentAt ?? Number.NEGATIVE_INFINITY, ...phoneSends);
        const wait = lastSentAt + NTE_SMS_RESEND_INTERVAL_MS - now;
        if (wait > 0) throw new NteUserError('sms_cooldown', `验证码发送过于频繁，请 ${Math.ceil(wait / 1000)} 秒后再试。`);
        if (phoneSends.length >= NTE_SMS_MAX_PER_PHONE_WINDOW) {
          throw new NteUserError('sms_limit', '该手机号近一小时验证码发送次数已达上限，请稍后再试。');
        }
        await tx.recordSmsSend(phoneHash, row.id, now);
        await tx.updateChallenge(row.id, { status: 'sms_sent', phoneHash, smsSendCount: row.smsSendCount + 1, smsSentAt: now }, now);
        return row;
      });
      try {
        await this.client.sendSms(challenge.deviceId, phone);
      } catch (error) {
        await this.recordChallengeFailure(challenge.id, 'send_sms', error);
        throw error;
      }
    });
  }

  login(token: string, phone: string, smsCode: string): Promise<NteBindingState> {
    return this.track(async () => {
      if (!PHONE_PATTERN.test(phone)) throw new NteUserError('invalid_phone', '请输入 11 位中国大陆手机号。');
      if (!SMS_CODE_PATTERN.test(smsCode)) throw new NteUserError('invalid_sms_code', '请输入短信中的数字验证码。');
      const phoneHash = this.lookupHash(`phone:${phone}`);
      const attemptId = randomUUID();
      const challenge = await this.store.exclusive(async (tx) => {
        const now = this.now();
        const row = await this.activeChallenge(tx, token, now);
        if (row.status !== 'sms_sent') throw invalidState();
        if (row.phoneHash !== phoneHash) throw new NteUserError('phone_mismatch', '手机号与接收验证码的手机号不一致。');
        if (row.loginAttemptId) throw new NteUserError('login_in_progress', '正在登录，请稍候。');
        await tx.updateChallenge(row.id, { loginAttemptId: attemptId }, now);
        return row;
      });

      let pending: NtePendingLogin;
      let roles: NteRole[];
      try {
        const laohu = await this.client.loginBySms(challenge.deviceId, phone, smsCode);
        const session = await this.client.userCenterLogin(challenge.deviceId, laohu);
        const auth = { accessToken: session.accessToken, deviceId: challenge.deviceId };
        roles = (await this.client.gameRoles(auth)).roles;
        pending = { ...session, laohu, deviceId: challenge.deviceId, issuedAt: this.now() };
      } catch (error) {
        await this.releaseLoginAttempt(challenge.id, attemptId, error);
        throw error;
      }
      if (!roles.length) {
        const error = new NteUserError('no_roles', '该塔吉多账号下没有异环游戏角色。');
        await this.releaseLoginAttempt(challenge.id, attemptId, error);
        throw error;
      }

      const completed = await this.store.exclusive(async (tx) => {
        const now = this.now();
        const row = await tx.challengeById(challenge.id);
        if (!row || row.status !== 'sms_sent' || row.loginAttemptId !== attemptId || row.expiresAt <= now) return null;
        const envelope = encryptEnvelopeJson(pending, pendingAad(row), this.kek);
        await tx.updateChallenge(row.id, {
          status: 'role_selecting',
          loginAttemptId: null,
          pendingCipher: envelope.cipherText,
          pendingMeta: envelope.meta,
          rolesJson: JSON.stringify(roles),
          failurePhase: null,
          failureStatus: null,
          failureCode: null,
        }, now);
        return tx.challengeById(row.id);
      });
      if (!completed) throw new NteUserError('binding_expired', '绑定已失效或已被取消，请在 QQ 中重新发送“异环绑定”。');
      return bindingState(completed);
    });
  }

  selectRole(token: string, roleId: string): Promise<{ confirmCode: string }> {
    return this.track(async () => {
      const confirmCode = createConfirmCode();
      await this.store.exclusive(async (tx) => {
        const now = this.now();
        const row = await this.activeChallenge(tx, token, now);
        if (row.status !== 'role_selecting' && row.status !== 'awaiting_confirmation') throw invalidState();
        if (!parseRoles(row.rolesJson).some((role) => role.uid === roleId)) {
          throw new NteUserError('role_not_found', '所选角色不属于本次登录的账号。');
        }
        await tx.updateChallenge(row.id, {
          status: 'awaiting_confirmation',
          selectedRoleId: roleId,
          confirmCodeHash: this.confirmHash(row, confirmCode),
        }, now);
      });
      return { confirmCode };
    });
  }

  confirm(ownerKey: string, confirmCode: string): Promise<NteAccountInfo> {
    return this.track(async () => {
      assertOwnerKey(ownerKey);
      if (!CONFIRM_CODE_PATTERN.test(confirmCode)) throw new NteUserError('invalid_confirm_code', '请输入绑定网页上显示的 6 位确认码。');
      const outcome = await this.store.exclusive(async (tx): Promise<ConfirmOutcome> => {
        const now = this.now();
        await this.expireStale(tx, now);
        const row = await tx.latestOwnerChallenge(ownerKey, 'awaiting_confirmation');
        if (!row) {
          return { kind: 'error', error: new NteUserError('no_pending_confirmation', '没有等待确认的异环绑定，请先发送“异环绑定”并在网页中完成登录和角色选择。') };
        }
        if (!row.confirmCodeHash || !constantTimeEqualHex(this.confirmHash(row, confirmCode), row.confirmCodeHash)) {
          const failures = row.confirmFailures + 1;
          if (failures >= NTE_CONFIRM_MAX_FAILURES) {
            await tx.updateChallenge(row.id, { confirmFailures: failures }, now);
            await tx.finishChallenge(row.id, 'failed', now);
            return { kind: 'error', error: new NteUserError('confirm_locked', '确认码错误次数过多，本次绑定已作废，请重新发送“异环绑定”。') };
          }
          await tx.updateChallenge(row.id, { confirmFailures: failures }, now);
          return {
            kind: 'error',
            error: new NteUserError('confirm_mismatch', `确认码不正确，还可尝试 ${NTE_CONFIRM_MAX_FAILURES - failures} 次。`),
          };
        }
        if (!row.pendingCipher || !row.pendingMeta || !row.selectedRoleId) throw new Error(`nte challenge ${row.id} is awaiting confirmation without pending login data`);
        const pending = decryptEnvelopeJson<NtePendingLogin>(row.pendingCipher, row.pendingMeta, pendingAad(row), this.kek);
        const roles = parseRoles(row.rolesJson);
        const role = roles.find((candidate) => candidate.uid === row.selectedRoleId);
        if (!role) throw new Error(`nte challenge ${row.id} selected a role outside its role list`);
        const credential: NteCredentialPayload = { accessToken: pending.accessToken, refreshToken: pending.refreshToken, deviceId: pending.deviceId };
        const envelope = encryptEnvelopeJson(credential, accountAad(pending.centerUid), this.kek);
        const loginEnvelope = encryptEnvelopeJson(pending.laohu, loginAad(pending.centerUid), this.kek);
        await tx.putAccountCredential(pending.centerUid, {
          credentialCipher: envelope.cipherText,
          credentialMeta: envelope.meta,
          loginCredentialCipher: loginEnvelope.cipherText,
          loginCredentialMeta: loginEnvelope.meta,
          kekId: this.kek.id,
          accessIssuedAt: pending.issuedAt,
          rolesJson: JSON.stringify(roles),
        }, now);
        const previous = await tx.binding(ownerKey);
        await tx.putBinding(ownerKey, pending.centerUid, role.uid, now);
        if (previous && previous.centerUid !== pending.centerUid) await this.removeAccountIfUnreferenced(tx, previous.centerUid);
        await tx.finishChallenge(row.id, 'confirmed', now);
        return { kind: 'confirmed', info: { ownerKey, centerUid: pending.centerUid, role, roles } };
      });
      if (outcome.kind === 'error') throw outcome.error;
      return outcome.info;
    });
  }

  getAccount(ownerKey: string): Promise<NteAccountInfo | null> {
    return this.track(async () => {
      assertOwnerKey(ownerKey);
      return this.ownerContext(ownerKey);
    });
  }

  switchRole(ownerKey: string, roleId: string): Promise<NteAccountInfo> {
    return this.track(async () => {
      assertOwnerKey(ownerKey);
      const binding = await this.store.read.binding(ownerKey);
      if (!binding) throw notBound();
      const { roles } = await this.authorized(binding.centerUid, (auth) => this.client.gameRoles(auth));
      const outcome = await this.store.exclusive(async (tx) => {
        const now = this.now();
        if (!(await tx.account(binding.centerUid))) return 'not_bound';
        await tx.updateAccountRoles(binding.centerUid, JSON.stringify(roles), now);
        if (!roles.some((role) => role.uid === roleId)) return 'role_not_found';
        return (await tx.setBindingRole(ownerKey, binding.centerUid, roleId, now)) ? 'switched' : 'rebound';
      });
      if (outcome === 'role_not_found') throw new NteUserError('role_not_found', '该角色不属于当前绑定的塔吉多账号。');
      if (outcome === 'rebound') throw new NteUserError('invalid_state', '绑定账号刚刚发生变化，请重新发送“异环切换”。');
      const owner = outcome === 'switched' ? await this.ownerContext(ownerKey) : null;
      if (!owner) throw notBound();
      return owner;
    });
  }

  unbind(ownerKey: string): Promise<void> {
    return this.track(async () => {
      assertOwnerKey(ownerKey);
      const removed = await this.store.exclusive(async (tx) => {
        const now = this.now();
        await tx.cancelOwnerChallenges(ownerKey, now);
        const binding = await tx.binding(ownerKey);
        if (!binding) return false;
        await tx.removeBinding(ownerKey);
        await this.removeAccountIfUnreferenced(tx, binding.centerUid);
        return true;
      });
      if (!removed) throw notBound();
    });
  }

  query(ownerKey: string, kind: NteQueryKind): Promise<NteQueryResult> {
    return this.track(async () => {
      const owner = await this.requireOwner(ownerKey);
      const uid = owner.role.uid;
      const data = await this.authorized(owner.centerUid, async (auth): Promise<NteQueryResult['data']> => {
        switch (kind) {
          case 'home':
            return requireRole('home', await this.client.roleHome(auth, uid), uid);
          case 'characters':
            return this.client.characters(auth, uid);
          case 'areas':
            return this.client.areaProgress(auth, uid);
          case 'achievements':
            return this.client.achievementProgress(auth, uid);
          case 'houses':
            return this.client.houses(auth, uid);
          case 'vehicles':
            return this.client.vehicles(auth, uid);
          case 'gacha':
            return requireRole('gacha', await this.client.gacha(auth), uid);
          case 'sign-calendar':
            return { state: await this.client.gameSignState(auth), rewards: await this.client.gameSignRewards(auth) };
        }
      });
      return { kind, role: owner.role, fetchedAt: this.now(), data };
    });
  }

  sign(ownerKey: string): Promise<NteSignResult[]> {
    return this.track(async () => {
      const owner = await this.requireOwner(ownerKey);
      const community = await this.signOne(owner, 'community', async (auth) => {
        if (await this.client.communitySignState(auth)) return { status: 'already_done', message: '社区今日已签到' };
        const reward = await this.client.communitySign(auth);
        const gains = [
          typeof reward.exp === 'number' ? `${reward.exp} 经验` : null,
          typeof reward.goldCoin === 'number' ? `${reward.goldCoin} 金币` : null,
        ].filter(Boolean);
        return { status: 'ok', message: gains.length ? `社区签到成功，获得 ${gains.join('、')}` : '社区签到成功' };
      });
      const game = await this.signOne(owner, 'game', async (auth) => {
        if ((await this.client.gameSignState(auth)).todaySign) return { status: 'already_done', message: '游戏今日已签到' };
        await this.client.gameSign(auth, owner.role.uid);
        return { status: 'ok', message: '游戏签到成功' };
      });
      return [community, game];
    });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    while (this.inflight.size) await Promise.allSettled([...this.inflight]);
  }

  private track<T>(operation: () => Promise<T>): Promise<T> {
    if (this.disposed) return Promise.reject(new NteUserError('disposed', '异环服务正在停止，请稍后再试。'));
    const task = operation();
    this.inflight.add(task);
    void task.then(() => this.inflight.delete(task), () => this.inflight.delete(task));
    return task;
  }

  private async signOne(
    owner: OwnerContext,
    kind: NteSignKind,
    action: (auth: NteAuth) => Promise<Pick<NteSignResult, 'status' | 'message'>>,
  ): Promise<NteSignResult> {
    let result: Pick<NteSignResult, 'status' | 'message'>;
    let failure: NteFailureDiagnostics | null = null;
    try {
      result = await this.authorized(owner.centerUid, action);
    } catch (error) {
      if (!(error instanceof NteProviderError) && !(error instanceof NteReauthRequiredError)) throw error;
      failure = diagnostics(error);
      result = { status: 'failed', message: error.message };
    }
    const now = this.now();
    await this.store.exclusive((tx) => tx.recordSignAttempt({
      ownerKey: owner.ownerKey,
      centerUid: owner.centerUid,
      roleId: owner.role.uid,
      kind,
      signDate: shanghaiDate(now),
      status: result.status,
      phase: failure?.phase ?? null,
      httpStatus: failure?.status ?? null,
      providerCode: failure?.code ?? null,
      createdAt: now,
    }));
    return { kind, ...result };
  }

  /**
   * Runs an upstream call with the account's access token. A stale token is refreshed first;
   * an auth rejection triggers one refresh and retry. Refreshes are shared per centerUid.
   */
  private async authorized<T>(centerUid: string, action: (auth: NteAuth) => Promise<T>): Promise<T> {
    const account = await this.store.read.account(centerUid);
    if (!account) throw notBound();
    if (account.reauthRequiredAt !== null) throw accountReauthError(account);
    const fresh = this.now() - account.accessIssuedAt < NTE_ACCESS_TOKEN_TTL_MS;
    const auth = fresh ? this.accountAuth(account) : await this.refreshAccount(account);
    try {
      return await action(auth);
    } catch (error) {
      if (!(error instanceof NteProviderError)) throw error;
      if (!fresh || !error.authFailure) {
        await this.recordAccountFailure(centerUid, error);
        throw error;
      }
      this.logger.warn('account %s rejected access token phase=%s status=%s code=%s; refreshing', centerUid, error.phase, error.status, error.code);
    }
    const retried = await this.refreshAccount(account);
    try {
      return await action(retried);
    } catch (error) {
      if (error instanceof NteProviderError) await this.recordAccountFailure(centerUid, error);
      throw error;
    }
  }

  private refreshAccount(seen: NteAccount): Promise<NteAuth> {
    const running = this.refreshing.get(seen.centerUid);
    if (running) return running;
    const task = this.rotateCredential(seen).finally(() => this.refreshing.delete(seen.centerUid));
    this.refreshing.set(seen.centerUid, task);
    return task;
  }

  private async rotateCredential(seen: NteAccount): Promise<NteAuth> {
    const latest = await this.store.read.account(seen.centerUid);
    if (!latest) throw notBound();
    if (latest.reauthRequiredAt !== null) throw accountReauthError(latest);
    if (latest.version !== seen.version) return this.accountAuth(latest);
    const credential = this.decryptAccount(latest);
    let tokens: NteTokens;
    try {
      tokens = await this.client.refresh(credential.deviceId, credential.refreshToken);
    } catch (error) {
      if (!(error instanceof NteProviderError)) throw error;
      this.logger.warn('account %s refresh failed status=%s code=%s', latest.centerUid, error.status, error.code);
      if (!error.authFailure) {
        await this.recordAccountFailure(latest.centerUid, error);
        throw error;
      }
      if (latest.loginCredentialCipher === null) {
        await this.store.exclusive((tx) => tx.markAccountReauthRequired(latest, diagnostics(error), this.now()));
        throw new NteReauthRequiredError(diagnostics(error));
      }
      if (latest.loginCredentialMeta === null) throw new Error('nte login credential metadata is missing');
      const laohu = decryptEnvelopeJson<NteLaohuAccount>(latest.loginCredentialCipher, latest.loginCredentialMeta, loginAad(latest.centerUid), this.kek);
      try {
        const session = await this.client.userCenterLogin(credential.deviceId, laohu);
        if (session.centerUid !== latest.centerUid) throw new NteProviderError('tajiduo_login', { code: 'account_mismatch' });
        tokens = session;
      } catch (loginError) {
        if (!(loginError instanceof NteProviderError)) throw loginError;
        await this.recordAccountFailure(latest.centerUid, loginError);
        if (!loginError.authFailure) throw loginError;
        await this.store.exclusive((tx) => tx.markAccountReauthRequired(latest, diagnostics(loginError), this.now()));
        throw new NteReauthRequiredError(diagnostics(loginError));
      }
    }
    const issuedAt = this.now();
    const envelope = encryptEnvelopeJson({ ...credential, ...tokens } satisfies NteCredentialPayload, accountAad(latest.centerUid), this.kek);
    const rotated = await this.store.exclusive((tx) => tx.rotateAccountCredential(latest, {
      credentialCipher: envelope.cipherText,
      credentialMeta: envelope.meta,
      accessIssuedAt: issuedAt,
    }, issuedAt));
    if (rotated) return { accessToken: tokens.accessToken, deviceId: credential.deviceId };
    const current = await this.store.read.account(latest.centerUid);
    if (!current) throw notBound();
    return this.accountAuth(current);
  }

  private accountAuth(account: NteAccount): NteAuth {
    const credential = this.decryptAccount(account);
    return { accessToken: credential.accessToken, deviceId: credential.deviceId };
  }

  private decryptAccount(account: NteAccount): NteCredentialPayload {
    return decryptEnvelopeJson<NteCredentialPayload>(account.credentialCipher, account.credentialMeta, accountAad(account.centerUid), this.kek);
  }

  private async ownerContext(ownerKey: string): Promise<OwnerContext | null> {
    const binding = await this.store.read.binding(ownerKey);
    if (!binding) return null;
    const account = await this.store.read.account(binding.centerUid);
    if (!account) throw new Error(`nte binding for ${ownerKey} references a missing account`);
    const roles = parseRoles(account.rolesJson);
    const role = roles.find((candidate) => candidate.uid === binding.roleId);
    if (!role) throw new NteUserError('role_not_found', '当前选择的角色已不在该账号的角色列表中，请发送“异环切换”重新选择。');
    return { ownerKey, centerUid: binding.centerUid, role, roles };
  }

  private async requireOwner(ownerKey: string): Promise<OwnerContext> {
    assertOwnerKey(ownerKey);
    const owner = await this.ownerContext(ownerKey);
    if (!owner) throw notBound();
    return owner;
  }

  private async activeChallenge(tx: NteStoreOperations, token: string, now: number): Promise<NteBindChallenge> {
    const row = await tx.challengeByTokenHash(sha256Hex(token));
    if (!row) throw new NteUserError('binding_not_found', '绑定链接无效，请在 QQ 中重新发送“异环绑定”。');
    if (NTE_ACTIVE_CHALLENGE_STATUSES.includes(row.status) && row.expiresAt <= now) {
      await tx.finishChallenge(row.id, 'expired', now);
      throw expired();
    }
    if (!NTE_ACTIVE_CHALLENGE_STATUSES.includes(row.status)) throw expired();
    return row;
  }

  private async expireStale(tx: NteStoreOperations, now: number): Promise<void> {
    await tx.expireChallenges(now);
  }

  private async removeAccountIfUnreferenced(tx: NteStoreOperations, centerUid: string): Promise<void> {
    if ((await tx.bindingCount(centerUid)) === 0) await tx.removeAccount(centerUid);
  }

  private async releaseLoginAttempt(challengeId: number, attemptId: string, error: unknown): Promise<void> {
    if (error instanceof NteProviderError) {
      this.logger.warn('binding %s login failed phase=%s status=%s code=%s', challengeId, error.phase, error.status, error.code);
    }
    await this.store.exclusive(async (tx) => {
      const now = this.now();
      const row = await tx.challengeById(challengeId);
      if (!row || row.loginAttemptId !== attemptId) return;
      const failures = row.loginFailures + 1;
      await tx.updateChallenge(row.id, { loginAttemptId: null, loginFailures: failures, ...challengeDiagnostics(error) }, now);
      if (failures >= NTE_LOGIN_MAX_FAILURES) await tx.finishChallenge(row.id, 'failed', now);
    });
  }

  private async recordChallengeFailure(challengeId: number, operation: string, error: unknown): Promise<void> {
    if (!(error instanceof NteProviderError)) return;
    this.logger.warn('binding %s %s failed phase=%s status=%s code=%s', challengeId, operation, error.phase, error.status, error.code);
    await this.store.exclusive((tx) => tx.recordChallengeFailure(challengeId, diagnostics(error), this.now()));
  }

  private async recordAccountFailure(centerUid: string, error: NteProviderError): Promise<void> {
    this.logger.warn('account %s request failed phase=%s status=%s code=%s', centerUid, error.phase, error.status, error.code);
    await this.store.exclusive((tx) => tx.recordAccountFailure(centerUid, diagnostics(error), this.now()));
  }

  private lookupHash(value: string): string {
    return createHmac('sha256', this.hmacKey).update(value).digest('hex');
  }

  private confirmHash(challenge: NteBindChallenge, confirmCode: string): string {
    return this.lookupHash(`confirm:${challenge.id}:${challenge.tokenHash}:${confirmCode}`);
  }
}

function bindingState(challenge: NteBindChallenge): NteBindingState {
  switch (challenge.status) {
    case 'created':
    case 'sms_sent':
      return { status: 'created', expiresAt: challenge.expiresAt, roles: [] };
    case 'role_selecting':
    case 'awaiting_confirmation':
      return { status: challenge.status, expiresAt: challenge.expiresAt, roles: parseRoles(challenge.rolesJson) };
    case 'confirmed':
      return { status: 'confirmed', expiresAt: challenge.expiresAt, roles: [] };
    case 'cancelled':
    case 'expired':
    case 'failed':
      return { status: 'expired', expiresAt: challenge.expiresAt, roles: [] };
  }
}

function requireRole(phase: Extract<NteProviderPhase, 'home' | 'gacha'>, data: Record<string, unknown>, uid: string): Record<string, unknown> {
  if (String(data.roleid) !== uid) throw new NteProviderError(phase, { code: 'role_mismatch' });
  return data;
}

function parseRoles(json: string | null): NteRole[] {
  if (!json) return [];
  return JSON.parse(json) as NteRole[];
}

function diagnostics(error: NteProviderError | NteReauthRequiredError): NteFailureDiagnostics {
  return { phase: error.phase, status: error.status, code: error.code };
}

function accountReauthError(account: NteAccount): NteReauthRequiredError {
  if (account.failurePhase === null) throw new Error('nte reauthorization state is missing failure diagnostics');
  return new NteReauthRequiredError({ phase: account.failurePhase, status: account.failureStatus, code: account.failureCode });
}

function challengeDiagnostics(error: unknown): Partial<NteBindChallenge> {
  if (error instanceof NteProviderError) return { failurePhase: error.phase, failureStatus: error.status, failureCode: error.code };
  if (error instanceof NteUserError) return { failurePhase: 'login', failureStatus: null, failureCode: error.reason };
  return { failurePhase: 'login', failureStatus: null, failureCode: 'internal' };
}

function pendingAad(challenge: Pick<NteBindChallenge, 'id' | 'tokenHash'>): string {
  return `nte:pending-login:v1:${challenge.id}:${challenge.tokenHash}`;
}

function accountAad(centerUid: string): string {
  return `nte:account-credential:v1:${centerUid}`;
}

function loginAad(centerUid: string): string {
  return `nte:login-credential:v1:${centerUid}`;
}

function shanghaiDate(now: number): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

function assertOwnerKey(ownerKey: string): void {
  if (!OWNER_KEY_PATTERN.test(ownerKey)) throw new NteUserError('invalid_owner', '无法识别当前用户身份。');
}

function invalidState(): NteUserError {
  return new NteUserError('invalid_state', '当前绑定步骤不允许该操作，请刷新绑定页面。');
}

function expired(): NteUserError {
  return new NteUserError('binding_expired', '绑定链接已失效，请在 QQ 中重新发送“异环绑定”。');
}

function notBound(): NteUserError {
  return new NteUserError('not_bound', '尚未绑定异环账号，请先发送“异环绑定”。');
}
