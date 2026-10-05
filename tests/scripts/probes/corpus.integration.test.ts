import './fixtures.js';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { probeCorpus } from './fixtures.js';

describe('chat reply probe corpus', () => {
  it('shares stable triggered prompts across direct and full-pipeline probes', () => {
    const manifest = probeCorpus.loadProbeManifest(
      resolve(process.cwd(), 'scripts/probes/lib/chat-reply-probe-cases.json'),
    );
    const caseIds = manifest.cases.map((probeCase) => probeCase.id);
    const dimensions = new Set(manifest.cases.flatMap((probeCase) => probeCase.dimensions));

    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.presetId).toBe('sakiko');
    expect(manifest.expectedModelId).toBe('gpt-5.6-luna');
    expect(manifest.expectedTransportModel).toBe('gpt-5.6-luna');
    expect(manifest.expectedReasoningEffort).toBe('medium');
    expect(new Set(caseIds).size).toBe(caseIds.length);
    expect(caseIds).toEqual([
      'human-casual-chat',
      'no-speaker-labels',
      'bounded-short-reply',
      'search-with-progress',
      'explicit-voice',
      'voice-informational-negative',
      'explicit-sticker',
      'sticker-informational-negative',
      'serious-no-sticker',
      'casual-sticker-celebration',
      'casual-sticker-surprise',
      'casual-sticker-teasing',
      'casual-sticker-playful',
    ]);
    expect(manifest.cases.every((probeCase) => probeCase.prompt.startsWith('saki '))).toBe(true);
    expect(dimensions).toEqual(new Set([
      'human_chat',
      'no_speaker_labels',
      'bounded_length',
      'search',
      'progress',
      'voice',
      'explicit_request',
      'informational_negative',
      'sticker',
      'serious',
      'sticker_negative',
      'casual_opportunity',
    ]));
    expect(
      manifest.cases.filter((probeCase) => probeCase.dimensions.includes('casual_opportunity')),
    ).toHaveLength(4);
  });

  it('defines a same-conversation cooldown sequence with aggregate behavior gates', () => {
    const manifest = probeCorpus.loadProbeManifest(
      resolve(process.cwd(), 'scripts/probes/lib/chat-reply-probe-cases.json'),
    );
    const [sequence] = probeCorpus.selectProbeSequences(manifest, 'modality-cooldown');
    const categoryCount = (category: string) => (
      sequence.turns.filter((turn) => turn.category === category).length
    );

    expect(sequence.id).toBe('modality-cooldown');
    expect(sequence.turns).toHaveLength(30);
    expect(new Set(sequence.turns.map((turn) => turn.id)).size).toBe(sequence.turns.length);
    expect(sequence.turns.every((turn) => turn.prompt.startsWith('saki '))).toBe(true);
    expect(categoryCount('casual_opportunity')).toBe(9);
    expect(categoryCount('explicit_sticker')).toBe(4);
    expect(categoryCount('serious_negative')).toBe(4);
    expect(categoryCount('informational_negative')).toBe(4);
    expect(sequence.turns.find((turn) => turn.id === 'context-recall')).toMatchObject({
      mustInclude: '银羽-Q7M4',
    });
    expect(sequence.thresholds).toEqual({
      casualStickerRate: { minExclusive: 0, maxExclusive: 0.7 },
      seriousStickerRate: { equals: 0 },
      informationalStickerRate: { equals: 0 },
      explicitStickerRate: { equals: 1 },
      maxStickersPerTurn: 1,
    });
    expect(() => probeCorpus.selectProbeSequences(manifest, 'missing-sequence'))
      .toThrow('unknown probe sequence id');

    const softMiss = probeCorpus.evaluateStatefulStickerRates({
      casual: 0,
      explicit: 0.5,
      serious: 0,
      informational: 0,
    }, sequence.thresholds);
    expect(softMiss.warnings).toHaveLength(1);
    expect(softMiss.verdict).toBe('passed_with_warnings');

    const offTarget = probeCorpus.evaluateStatefulStickerRates({
      casual: 0.2,
      explicit: 1,
      serious: 0.25,
      informational: 0.25,
    }, sequence.thresholds);
    expect(offTarget.warnings).toHaveLength(2);
    expect(offTarget.verdict).toBe('passed_with_warnings');
  });

  it('selects the same ordered case IDs for either runner', () => {
    const manifest = probeCorpus.loadProbeManifest(
      resolve(process.cwd(), 'scripts/probes/lib/chat-reply-probe-cases.json'),
    );

    expect(probeCorpus.selectProbeCases(manifest, 'serious-no-sticker,human-casual-chat'))
      .toEqual([
        expect.objectContaining({ id: 'serious-no-sticker' }),
        expect.objectContaining({ id: 'human-casual-chat' }),
      ]);
    expect(() => probeCorpus.selectProbeCases(manifest, 'missing-case')).toThrow('unknown probe case id');
  });

  it('documents the read-only direct runner controls', () => {
    const output = execFileSync('bash', [resolve(process.cwd(), 'scripts/probes/probe-direct-model.sh'), '--help'], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });

    expect(output).toContain('never creates');
    expect(output).toContain('PROBE_CASE_IDS');
    expect(output).toContain('PROBE_REPETITIONS');
    expect(output).toContain('PROBE_REASONING_EFFORT');

    const fullPipelineOutput = execFileSync(
      'bash',
      [resolve(process.cwd(), 'scripts/probes/smoke-chat-replies.sh'), '--help'],
      { cwd: process.cwd(), encoding: 'utf8' },
    );
    expect(fullPipelineOutput).toContain('full QQBot pipeline');
    expect(fullPipelineOutput).toContain('PROBE_CASE_IDS');
    expect(fullPipelineOutput).toContain('PROBE_MODE');
    expect(fullPipelineOutput).toContain('PROBE_SEQUENCE_IDS');
    expect(fullPipelineOutput).toContain('PROBE_REPETITIONS');
    expect(fullPipelineOutput).toContain('non-production temporary group');
  });
});
