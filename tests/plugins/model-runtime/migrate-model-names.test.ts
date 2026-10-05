import '../../../src/plugins/shared/chatluna-init.js';
import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
import { migrateNativeModelNames } from '../../../src/plugins/model-runtime/migrate-model-names.js';
const require = createRequire(process.cwd() + '/package.json');

it('migrates native conversation and constraint model names once', async () => {
  const { Context } = require('koishi');
  const { ChatLunaService } = require('koishi-plugin-chatluna/services/chat');
  const ctx = new Context();
  ctx.plugin(require('@koishijs/plugin-database-memory').default);
  await ctx.start();
  try {
    ChatLunaService.prototype._defineDatabase.call({ ctx });
    await ctx.model.prepared();
    await ctx.database.create('chatluna_conversation', { id: 'c', model: 'qqbot-primary/main' });
    await ctx.database.create('chatluna_constraint', { name: 'test', defaultModel: 'qqbot-primary/main', fixedModel: 'qqbot-primary/main' });
    const snapshot = { models: [{ connectionId: 'primary', id: 'main', transportModel: 'provider/model', requestDefaults: { reasoningEffort: 'high' } }] } as never;
    await migrateNativeModelNames(ctx, snapshot);
    const name = 'qqbot-primary.main/provider/model-high-thinking';
    expect((await ctx.database.get('chatluna_conversation', {}))[0].model).toBe(name);
    expect((await ctx.database.get('chatluna_constraint', {}))[0]).toMatchObject({ defaultModel: name, fixedModel: name });
    await ctx.database.set('chatluna_conversation', { id: 'c' }, { model: 'another/model' });
    await migrateNativeModelNames(ctx, snapshot);
    expect((await ctx.database.get('chatluna_conversation', {}))[0].model).toBe('another/model');
    await ctx.database.create('chatluna_conversation', { id: 'bound', model: name });
    const updated = { models: [{ connectionId: 'primary', id: 'main', transportModel: 'new/model', requestDefaults: { reasoningEffort: 'low' } }] } as never;
    await migrateNativeModelNames(ctx, updated);
    expect((await ctx.database.get('chatluna_conversation', { id: 'bound' }))[0].model).toBe('qqbot-primary.main/new/model-low-thinking');
    expect((await ctx.database.get('chatluna_conversation', { id: 'c' }))[0].model).toBe('another/model');
    expect((await ctx.database.get('chatluna_constraint', {}))[0]).toMatchObject({ defaultModel: 'qqbot-primary.main/new/model-low-thinking', fixedModel: 'qqbot-primary.main/new/model-low-thinking' });
  } finally { await ctx.stop(); }
});
