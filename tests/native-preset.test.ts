import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { loadRolePreset, loadContextPreset, compileContextPreset } from '../src/plugins/presets/compiler.js';
import { nativePreset } from '../src/plugins/presets/native.js';

describe('native preset publication', () => {
  it.each(['catgirl', 'empty', 'sakiko', 'sakiko-cold', 'sydney'])('maps bundled %s role and output limits', async id => {
    const role = loadRolePreset(await readFile(`data/chathub/role-presets/${id}.yml`, 'utf8'), { source: 'bundled' });
    const preset = loadContextPreset(await readFile(`data/chathub/context-presets/${id}.yml`, 'utf8'), role, { source: 'bundled' });
    const native = nativePreset(preset);
    expect(native.keywords).toContain(id);
    expect(native.prompts.map(m => m.content)).toEqual(role.messages.map(m => m.content));
    expect(native.config.maxOutputToken).toBe(preset.promptConfig.maxOutputToken);
    const history = preset.definition.blocks.find(b => b.type === 'chatHistory')!;
    if (history.type === 'chatHistory') history.maxTokens = 100;
    expect(() => compileContextPreset(preset.definition, role, { source: 'runtime', raw: '' })).toThrow('per-block token limits');
  });
});
