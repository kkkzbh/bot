import type { Context } from 'koishi';
import type {} from 'koishi-plugin-chatluna/services/chat';
import { canonicalModelName, type ModelRuntimeSnapshot } from '../../model-config/index.js';

export async function migrateNativeModelNames(ctx: Context, snapshot: ModelRuntimeSnapshot) {
  const key = 'qqbot.native-model-names.v1';
  const migrated = (await ctx.database.get('chatluna_meta', { key })).length > 0;
  if (!migrated) {
    for (const model of snapshot.models) {
      const old = `qqbot-${model.connectionId}/${model.id}`;
      const name = canonicalModelName({ id: model.connectionId }, model);
      await ctx.database.set('chatluna_conversation', { model: old }, { model: name });
      await ctx.database.set('chatluna_constraint', { defaultModel: old }, { defaultModel: name });
      await ctx.database.set('chatluna_constraint', { fixedModel: old }, { fixedModel: name });
    }
    await ctx.database.upsert('chatluna_meta', [{ key, value: '1', updatedAt: new Date() }]);
  }
  await synchronizeModelReferences(ctx, snapshot);
}


/** A profile owns one native platform; its transport model can change on apply. */
async function synchronizeModelReferences(ctx: Context, snapshot: ModelRuntimeSnapshot) {
  const profiles = new Map(snapshot.models.map(model => {
    const name = canonicalModelName({ id: model.connectionId }, model);
    return [name.slice(0, name.indexOf('/')), name];
  }));
  const resolve = <T extends string | null | undefined>(name: T): string | T => {
    if (!name) return name;
    const platform = name.slice(0, name.indexOf('/'));
    return profiles.get(platform) ?? name;
  };
  for (const row of await ctx.database.get('chatluna_conversation', {}, ['id', 'model'])) {
    const model = resolve(row.model);
    if (model !== row.model) await ctx.database.set('chatluna_conversation', { id: row.id }, { model });
  }
  for (const row of await ctx.database.get('chatluna_constraint', {}, ['id', 'defaultModel', 'fixedModel'])) {
    const defaultModel = resolve(row.defaultModel);
    const fixedModel = resolve(row.fixedModel);
    if (defaultModel !== row.defaultModel || fixedModel !== row.fixedModel) {
      await ctx.database.set('chatluna_constraint', { id: row.id }, { defaultModel, fixedModel });
    }
  }
}
