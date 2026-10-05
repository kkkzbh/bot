import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { createTemporaryDirectory } from '../../support/temporary-directory.js';

interface StatefulProbeSequence {
  id: string;
  turns: Array<{ id: string; prompt: string; category: string; mustInclude?: string }>;
  thresholds: {
    casualStickerRate: { minExclusive: number; maxExclusive: number };
    seriousStickerRate: { equals: number };
    informationalStickerRate: { equals: number };
    explicitStickerRate: { equals: number };
    maxStickersPerTurn: number;
  };
}

// eslint-disable-next-line @typescript-eslint/no-require-imports
const shared = require('../../../scripts/probes/lib/probe-local-bot-shared.cjs') as {
  DEFAULT_PROBE_GROUP_ID: string;
  LIVE_ACCEPTANCE_GROUP_ID: string;
  PROBE_LOCK_FILE: string;
  TEMP_PROBE_GROUP_PREFIX: string;
  TEMP_PROBE_USER_PREFIX: string;
  classifyDeliveredTypedMedia: (
    orchestrations: unknown[],
    captures: unknown[],
  ) => { voice: boolean; sticker: boolean; image: boolean; ambiguous: boolean };
  evaluateTurnTerminal: (
    orchestrations: unknown[],
    captures: unknown[],
    deliveryCompletions: unknown[],
  ) => { terminal: boolean; status: string | null; at: number | null };
  evaluateVisualDeliveryExpectation: (
    mode: 'allowed' | 'discouraged' | 'required',
    media: { voice: boolean; sticker: boolean; image: boolean; ambiguous: boolean },
  ) => { ok: boolean; reason: string | null };
  isOwnedTemporaryProbeGroupId: (value: unknown) => boolean;
  isOwnedTemporaryProbeUserId: (value: unknown) => boolean;
  isCaptureAfterOrchestration: (capture: unknown, orchestration: unknown) => boolean;
  isSuccessfulDeliveryCapture: (capture: unknown) => boolean;
  latestTerminalOrchestration: (orchestrations: unknown[]) => unknown;
  normalizeVisibleContent: (content: unknown) => string;
  resolveOwnedProbeTurnCapture: (input: {
    channelId: unknown;
    fakeChannelId: string;
    fakeUserId: string;
    options: unknown;
    activeTurnCapture: unknown;
    turnCapturesByMessageId: Map<number, unknown>;
  }) => unknown;
  serializePayload: (content: unknown) => unknown;
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
const visibleOutput = require('../../../scripts/probes/lib/probe-visible-output.cjs') as {
  INTERNAL_METADATA_TOKENS: readonly string[];
  findInternalMetadataLeak: (value: unknown) => string | null;
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
const probeCorpus = require('../../../scripts/probes/lib/chat-reply-probe-corpus.cjs') as {
  evaluateStatefulStickerRates: (
    rates: { casual: number; explicit: number; serious: number; informational: number },
    thresholds: StatefulProbeSequence['thresholds'],
  ) => { warnings: string[]; verdict: 'passed' | 'passed_with_warnings' };
  loadProbeManifest: (path: string) => {
    schemaVersion: number;
    presetId: string;
    expectedModelId: string;
    expectedTransportModel: string;
    expectedReasoningEffort: string;
    cases: Array<{ id: string; prompt: string; dimensions: string[] }>;
    statefulSequences: StatefulProbeSequence[];
  };
  selectProbeCases: (
    manifest: { cases: Array<{ id: string }> },
    ids?: string,
  ) => Array<{ id: string }>;
  selectProbeSequences: (
    manifest: { statefulSequences: StatefulProbeSequence[] },
    ids?: string,
  ) => StatefulProbeSequence[];
};


function createTempDir(): string {
  const dir = createTemporaryDirectory('qqbot-probe-test-');
  return dir;
}


function sqlite(dbPath: string, sql: string): string {
  return execFileSync('sqlite3', [dbPath, sql], { encoding: 'utf8' }).trim();
}

const OWNERSHIP_TOKEN = '6ba7b810-9dad-4f45-8d18-4d90a8f92784';

const OWNED_USER_ID = `${shared.TEMP_PROBE_USER_PREFIX}000000101`;

const OWNED_GROUP_ID = `${shared.TEMP_PROBE_GROUP_PREFIX}000000101`;

function createOwnershipJournal(
  dir: string,
  overrides: Record<string, unknown> = {},
): string {
  const ownershipDir = join(dir, 'probe-ownership');
  mkdirSync(ownershipDir, { recursive: true });
  const token = String(overrides.token ?? OWNERSHIP_TOKEN);
  const path = join(ownershipDir, `${token}.json`);
  writeFileSync(path, `${JSON.stringify({
    schemaVersion: 1,
    owner: 'qqbot-probe',
    token,
    userId: OWNED_USER_ID,
    groupId: OWNED_GROUP_ID,
    phase: 'installed',
    createdAt: '2026-08-04T00:00:00.000Z',
    bindingKey: `shared:onebot:2219854433:${OWNED_GROUP_ID}:preset:sakiko`,
    conversationId: 'probe-conversation',
    previousBinding: {
      bindingKey: `shared:onebot:2219854433:${OWNED_GROUP_ID}:preset:sakiko`,
      activeConversationId: 'previous-conversation',
      lastConversationId: null,
      updatedAt: 100,
    },
    ...overrides,
  })}\n`);
  return path;
}

export { createOwnershipJournal, createTempDir, OWNED_GROUP_ID, OWNED_USER_ID, OWNERSHIP_TOKEN, probeCorpus, shared, sqlite, visibleOutput };
