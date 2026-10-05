import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { loadRolePreset, parseRolePreset } from '../../../src/plugins/presets/compiler.js';
import { resolveRoutineState } from '../../../src/plugins/shared/presets/routine.js';
import { buildUserContextReference, resolvePersonaRoutineState } from '../../../src/plugins/reply/prompt/turn-context.js';

const routine = [
  { days: 'weekday', start: '08:00', end: '12:00', state: 'class' },
  { days: 'weekend', start: '08:00', end: '12:00', state: 'weekend morning' },
  { days: 'weekday', start: '23:00', end: '01:00', state: 'weekday late night' },
] as const;

// Asia/Shanghai is UTC+8 with no DST.
const at = (iso: string) => Date.parse(`${iso}+08:00`);

describe('role preset routine', () => {
  it('picks the slot matching local weekday and time', () => {
    expect(resolveRoutineState(routine, 'Asia/Shanghai', at('2026-09-25T09:30:00'))).toBe('class'); // Friday
    expect(resolveRoutineState(routine, 'Asia/Shanghai', at('2026-09-26T09:30:00'))).toBe('weekend morning');
    expect(resolveRoutineState(routine, 'Asia/Shanghai', at('2026-09-25T12:00:00'))).toBeNull();
  });

  it('attributes the part after midnight to the day the slot started', () => {
    expect(resolveRoutineState(routine, 'Asia/Shanghai', at('2026-09-26T00:30:00'))).toBe('weekday late night'); // Friday night
    expect(resolveRoutineState(routine, 'Asia/Shanghai', at('2026-09-27T00:30:00'))).toBeNull(); // Saturday night
  });

  it('adds persona_state to the turn reference only when a slot matches', () => {
    const now = at('2026-09-25T09:30:00');
    expect(buildUserContextReference('A', now, { personaState: resolvePersonaRoutineState(routine, now), chatType: 'private' }))
      .toMatchObject({ persona_state: 'class', chat_type: 'private' });
    expect(buildUserContextReference('A', now)).not.toHaveProperty('persona_state');
  });

  it('rejects malformed routine slots', () => {
    const base = 'schemaVersion: 1\nid: x\ndisplayName: X\nmessages: []\n';
    expect(() => parseRolePreset(`${base}routine:\n  - {days: weekday, start: '8:00', end: '09:00', state: s}\n`)).toThrow();
    expect(() => parseRolePreset(`${base}routine:\n  - {days: weekday, start: '09:00', end: '09:00', state: s}\n`)).toThrow();
  });

  it('bundled sakiko routine covers every minute of the week', async () => {
    const raw = await readFile('data/chathub/role-presets/sakiko.yml', 'utf8');
    const preset = loadRolePreset(raw, { source: 'bundled' });
    const monday = at('2026-09-21T00:00:00');
    for (let minute = 0; minute < 7 * 24 * 60; minute += 10) {
      expect(resolveRoutineState(preset.definition.routine, 'Asia/Shanghai', monday + minute * 60_000)).not.toBeNull();
    }
  });
});
