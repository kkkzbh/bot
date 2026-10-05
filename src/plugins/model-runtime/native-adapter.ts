import '../../shared/chatluna/init.js';
import type { Context } from 'koishi';
import { ModelCapabilities } from 'koishi-plugin-chatluna/llm-core/platform/types';
import { canonicalModelName, type ModelDefinition } from '../../model-config/index.js';
import type { Config } from 'koishi-plugin-chatluna-openai-like-adapter';
const adapter = require('koishi-plugin-chatluna-openai-like-adapter') as typeof import('koishi-plugin-chatluna-openai-like-adapter');
export interface NativeModelRegistration { dispose(): Promise<void> }

export function nativeAdapterConfig(connectionId: string, transport: { baseUrl: string; apiKey: string | null }, model: ModelDefinition): Config {
  if (model.requestDefaults.reasoningEffort === 'ultra') throw new Error(`Model ${model.id}: native ChatLuna does not support ultra reasoning; select a native reasoning level.`);
  const name = canonicalModelName({ id: connectionId }, model);
  const slash = name.indexOf('/');
  const capabilities = [ModelCapabilities.TextInput];
  if (model.capabilities.tools) capabilities.push(ModelCapabilities.ToolCall);
  if (model.capabilities.vision) capabilities.push(ModelCapabilities.ImageInput);
  return adapter.Config({
    platform: name.slice(0, slash),
    apiKeys: [[transport.apiKey ?? 'no-key', transport.baseUrl, true]],
    pullModels: false,
    additionalModels: [{ model: name.slice(slash + 1), modelType: 'LLM 大语言模型', contextSize: model.contextSize, modelCapabilities: capabilities }],
    responseApi: model.requestMode === 'responses',
    temperature: model.requestDefaults.temperature ?? 1,
    timeout: model.timeoutMs,
    maxContextRatio: 1,
  } as Config);
}

/** Publish configuration only. Upstream owns clients, requesters and disposal. */
export function registerNativeModels(ctx: Context, connectionId: string, transport: { baseUrl: string; apiKey: string | null }, models: ModelDefinition[]): NativeModelRegistration {
  const configs = models.map(model => nativeAdapterConfig(connectionId, transport, model));
  const forks = configs.map(config => ctx.plugin({ name: 'native-model-adapter', reusable: true, inject: ['chatluna'], apply: adapter.apply }, config));
  return { dispose: async () => { for (const fork of forks.reverse()) await fork.dispose(); } };
}
