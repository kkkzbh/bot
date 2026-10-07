export interface NteRole {
  uid: string;
  nickname: string;
  serverId: string | null;
  serverName: string | null;
}

export interface NteAccountInfo {
  ownerKey: string;
  centerUid: string;
  role: NteRole;
  roles: NteRole[];
}

export type NteQueryKind = 'home' | 'characters' | 'gacha' | 'areas' | 'achievements' | 'houses' | 'vehicles' | 'sign-calendar';
export interface NteQueryResult {
  kind: NteQueryKind;
  role: NteRole;
  fetchedAt: number;
  data: Record<string, unknown> | Record<string, unknown>[];
}

export interface NteSignResult {
  kind: 'community' | 'game';
  status: 'ok' | 'already_done' | 'failed';
  message: string;
}

export interface NteBindingState {
  status: 'created' | 'role_selecting' | 'awaiting_confirmation' | 'confirmed' | 'expired';
  expiresAt: number;
  roles: NteRole[];
}

export interface NteAnnouncement {
  id: string;
  title: string;
  text: string;
  images: string[];
  url: string;
  publishedAt: number;
}

export interface NteCode {
  code: string;
  rewards: string;
  region: 'cn';
  expiresAt: number | null;
  status: 'announced' | 'expired' | 'unverified';
  sourceUrl: string;
  publishedAt: number;
}

export interface NteTeam {
  id: string;
  name: string;
  description: string;
  icon: string;
  images: string[];
}

export interface NteCalendarEvent {
  id: string;
  title: string;
  startsAt: number | null;
  endsAt: number | null;
  sourceUrl: string;
}

export interface NteMaterialCost {
  name: string;
  quantity: number;
  icon?: string;
}

export interface NteMaterialPlan {
  characterId: string;
  characterName: string;
  fromLevel: number;
  toLevel: number;
  costs: NteMaterialCost[];
  version: string;
  sourceUrl: string;
  description: string;
}
