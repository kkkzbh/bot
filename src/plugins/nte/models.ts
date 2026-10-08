import type { NteLaohuAccount } from './client.js';

export type NteChallengeStatus =
  | 'created'
  | 'sms_sent'
  | 'role_selecting'
  | 'awaiting_confirmation'
  | 'confirmed'
  | 'cancelled'
  | 'expired'
  | 'failed';

export const NTE_ACTIVE_CHALLENGE_STATUSES: NteChallengeStatus[] = ['created', 'sms_sent', 'role_selecting', 'awaiting_confirmation'];

/** One web binding attempt. Pending secrets live only in the encrypted envelope and are erased when the attempt ends. */
export interface NteBindChallenge {
  id: number;
  tokenHash: string;
  ownerKey: string;
  status: NteChallengeStatus;
  deviceId: string;
  phoneHash: string | null;
  smsSendCount: number;
  smsSentAt: number | null;
  loginAttemptId: string | null;
  loginFailures: number;
  pendingCipher: string | null;
  pendingMeta: string | null;
  rolesJson: string | null;
  selectedRoleId: string | null;
  confirmCodeHash: string | null;
  confirmFailures: number;
  failurePhase: string | null;
  failureStatus: number | null;
  failureCode: string | null;
  expiresAt: number;
  createdAt: number;
  updatedAt: number;
}

/** A reserved SMS send, kept per phone hash so limits hold across challenges and concurrent requests. */
export interface NteSmsSend {
  id: number;
  phoneHash: string;
  challengeId: number;
  sentAt: number;
}

/** The Tajiduo account credential, shared by every owner bound to the same centerUid. */
export interface NteAccount {
  id: number;
  centerUid: string;
  credentialCipher: string;
  credentialMeta: string;
  loginCredentialCipher: string | null;
  loginCredentialMeta: string | null;
  kekId: string;
  version: number;
  accessIssuedAt: number;
  rolesJson: string;
  reauthRequiredAt: number | null;
  failurePhase: string | null;
  failureStatus: number | null;
  failureCode: string | null;
  failureAt: number | null;
  createdAt: number;
  updatedAt: number;
}

/** A platform user's link to an account and the game role they selected. */
export interface NteBinding {
  id: number;
  ownerKey: string;
  centerUid: string;
  roleId: string;
  createdAt: number;
  updatedAt: number;
}

export type NteSignKind = 'community' | 'game';
export type NteSignStatus = 'ok' | 'already_done' | 'failed';

export interface NteSignAttempt {
  id: number;
  ownerKey: string;
  centerUid: string;
  roleId: string;
  kind: NteSignKind;
  signDate: string;
  status: NteSignStatus;
  phase: string | null;
  httpStatus: number | null;
  providerCode: string | null;
  createdAt: number;
}

/** Decrypted account credential payload. */
export interface NteCredentialPayload {
  accessToken: string;
  refreshToken: string;
  deviceId: string;
}

/** Decrypted pending login result held by a challenge until QQ confirmation. */
export interface NtePendingLogin extends NteCredentialPayload {
  laohu: NteLaohuAccount;
  centerUid: string;
  issuedAt: number;
}

declare module 'koishi' {
  interface Tables {
    nte_bind_challenge: NteBindChallenge;
    nte_sms_send: NteSmsSend;
    nte_account: NteAccount;
    nte_binding: NteBinding;
    nte_sign_attempt: NteSignAttempt;
  }
}
