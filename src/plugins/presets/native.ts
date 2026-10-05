import { ContextPresetCompileError, type CompiledPreset } from '../../shared/presets/schema.js';
export function nativePreset(preset: CompiledPreset) {
  const blocks = preset.definition.blocks;
  const fail = (detail: string): never => { throw new ContextPresetCompileError('invalid_schema', 'structure', `Preset ${preset.id} cannot use native ChatLuna: ${detail}`); };
  const core = blocks.filter(b => ['role', 'chatHistory', 'requestDocuments', 'currentInput', 'agentScratchpad', 'modelOutput'].includes(b.type));
  const order = ['role', 'chatHistory', 'requestDocuments', 'currentInput', 'agentScratchpad', 'modelOutput'];
  if (core.some((b, i) => i > 0 && order.indexOf(b.type) < order.indexOf(core[i - 1].type))) {
    fail('use the standard role/history/documents/input/scratchpad/output order.');
  }
  const priorities: Record<string, number> = { chatHistory: 100, requestDocuments: 50, agentScratchpad: 400 };
  for (const block of blocks) {
    if ('maxTokens' in block && block.maxTokens !== null) fail(`${block.id}: per-block token limits are retired; ChatLuna manages context compression.`);
    if (block.type in priorities && 'enabled' in block && (!block.enabled || block.budgetPriority !== priorities[block.type])) {
      fail(`${block.id}: enable this native stage and use its standard priority ${priorities[block.type]}.`);
    }
    if (block.type === 'longMemory') fail('long-term memory is provided by the QQBot memory plugin; remove the longMemory block.');
  }
  if (preset.promptConfig.postHandler) fail('post-handlers must be registered through the native preset API.');
  const lores = preset.loreBlocks.filter(b => b.enabled);
  const notes = preset.authorsNoteBlocks.filter(b => b.enabled);
  const knowledge = preset.knowledgeBlocks.filter(b => b.enabled);
  if (lores.length > 1 || notes.length > 1 || knowledge.length > 1) fail('use one lore, authors-note and knowledge block per native preset.');
  return {
    keywords: [preset.id, ...preset.aliases],
    prompts: preset.role.messages.map(message => ({ role: message.getType(), content: message.content })),
    format_user_prompt: preset.inputFormat ?? undefined,
    world_lores: lores.flatMap(b => b.entries.map(entry => ({ ...b.defaults, ...entry }))),
    authors_note: notes.length ? { content: notes[0].content, insertFrequency: notes[0].insertFrequency } : undefined,
    knowledge: knowledge.length ? { knowledge: knowledge[0].sources, prompt: knowledge[0].prompt ?? undefined } : undefined,
    config: { ...preset.promptConfig, loreBooksPrompt: lores[0]?.prompt ?? undefined },
  };
}
