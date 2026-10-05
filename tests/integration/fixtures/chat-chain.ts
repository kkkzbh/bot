import { vi } from 'vitest';
import Module, { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { createTemporaryDirectory } from '../../support/temporary-directory.js';
import { apply as applyReply, Config as ReplyConfig } from '../../../src/plugins/reply/index.js';
import { apply as applyModelGuard } from '../../../src/plugins/model-guard/index.js';
import { apply as applySticker, Config as StickerConfig } from '../../../src/plugins/sticker/index.js';
import { apply as applyAttachment, Config as AttachmentConfig } from '../../../src/plugins/attachment/index.js';
import { apply as applyMemory, Config as MemoryConfig } from '../../../src/plugins/memory/index.js';
import { apply as applyNativeFeatureChat } from '../../../src/plugins/native-feature-chat/index.js';
import { apply as applyGroupNatural, Config as GroupNaturalConfig } from '../../../src/plugins/triggers/group-natural/index.js';

const require = createRequire(__filename);

// Load the CommonJS builds the Koishi runtime uses.
vi.mock('koishi', async () => (await import('node:module')).createRequire(import.meta.url)('koishi'));
vi.mock('koishi-plugin-chatluna/chains', async () => (await import('node:module')).createRequire(import.meta.url)('koishi-plugin-chatluna/chains'));
vi.mock('koishi-plugin-chatluna/services/chat', async () => (await import('node:module')).createRequire(import.meta.url)('koishi-plugin-chatluna/services/chat'));
vi.mock('koishi-plugin-chatluna/utils/string', async () => (await import('node:module')).createRequire(import.meta.url)('koishi-plugin-chatluna/utils/string'));
vi.mock('koishi-plugin-chatluna/utils/request', async () => (await import('node:module')).createRequire(import.meta.url)('koishi-plugin-chatluna/utils/request'));
vi.mock('koishi-plugin-chatluna/utils/lock', async () => (await import('node:module')).createRequire(import.meta.url)('koishi-plugin-chatluna/utils/lock'));
vi.mock('koishi-plugin-chatluna/utils/logger', async () => (await import('node:module')).createRequire(import.meta.url)('koishi-plugin-chatluna/utils/logger'));
vi.mock('koishi-plugin-chatluna/llm-core/platform/config', async () => (await import('node:module')).createRequire(import.meta.url)('koishi-plugin-chatluna/llm-core/platform/config'));
vi.mock('koishi-plugin-chatluna/llm-core/platform/types', async () => (await import('node:module')).createRequire(import.meta.url)('koishi-plugin-chatluna/llm-core/platform/types'));

type ChatChain = {
  _graph: { build: () => Array<Array<{ name: string }>> };
};

export type ChatChainPlugin =
  | 'reply'
  | 'model-guard'
  | 'sticker'
  | 'attachment'
  | 'memory'
  | 'native-feature-chat'
  | 'group-natural';

/** Any property is a callable no-op, so registration code runs without the services it does not exercise. */
const inert: any = new Proxy(function inert() {}, {
  get: (_target, key) => (key === 'then' ? undefined : key === Symbol.toPrimitive ? () => '' : inert),
  apply: () => inert,
});

function permissive<T extends object>(target: T): T & Record<string, any> {
  return new Proxy(target, {
    get: (object, key) => (key in object ? (object as any)[key] : inert),
  }) as T & Record<string, any>;
}

/** ChatLuna 1.4 bundles its built-in chain middlewares into one unexported function. */
function loadChatLunaBuiltinMiddlewares(): (ctx: unknown, config: unknown) => Promise<void> {
  const file = require.resolve('koishi-plugin-chatluna');
  const loaded = new Module(file) as Module & { _compile: (source: string, filename: string) => void };
  loaded.filename = file;
  loaded.paths = (Module as any)._nodeModulePaths(dirname(file));
  loaded._compile(`${readFileSync(file, 'utf8')}\nmodule.exports.__builtinMiddlewares = middleware;\n`, file);
  return (loaded.exports as any).__builtinMiddlewares;
}

/** The project's koishi.yml entry for a local plugin, with environment interpolations left unset. */
function projectConfig(packageName: string): Record<string, unknown> {
  const find = (node: unknown): Record<string, unknown> | undefined => {
    if (!node || typeof node !== 'object') return undefined;
    for (const [key, value] of Object.entries(node)) {
      if (key.split(':')[0] === packageName) return value as Record<string, unknown>;
      const nested = find(value);
      if (nested) return nested;
    }
    return undefined;
  };
  const entry = find(parseYaml(readFileSync('koishi.yml', 'utf8')));
  if (!entry) throw new Error(`koishi.yml has no ${packageName} entry.`);
  return Object.fromEntries(Object.entries(entry)
    .filter(([key]) => !key.startsWith('$'))
    .map(([key, value]) => [key, typeof value === 'string' && value.startsWith('${{') ? '' : value]));
}

function configure<T>(schema: unknown, packageName: string, values: Record<string, unknown> = {}): T {
  return (schema as (value: unknown) => T)({ ...projectConfig(packageName), ...values });
}

export async function createChatChainHarness(plugins: ChatChainPlugin[]) {
  const { ChatChain } = require('koishi-plugin-chatluna/chains') as {
    ChatChain: new (ctx: unknown, config: unknown) => ChatChain;
  };
  const events = new Map<string, Array<(...args: unknown[]) => unknown>>();
  const scopes: Array<{ deps: string[]; apply: (scope: unknown) => unknown }> = [];
  const chatluna = permissive<Record<string, unknown>>({});
  const ctx = permissive<Record<string, any>>({
    baseDir: process.cwd(),
    bots: {},
    chatluna,
    get: (name: string) => (name === 'chatluna' ? chatluna : undefined),
    on: (name: string, handler: (...args: unknown[]) => unknown) => {
      events.set(name, [...(events.get(name) ?? []), handler]);
      return () => undefined;
    },
    effect: (execute: () => unknown) => execute(),
    inject: (deps: string[], apply: (scope: unknown) => unknown) => { scopes.push({ deps, apply }); },
    set(name: string, value: unknown) { this[name] = value; },
    logger: () => ({ info() {}, warn() {}, error() {}, debug() {} }),
  });
  const chain = new ChatChain(ctx, {});
  chatluna.chatChain = chain;
  await loadChatLunaBuiltinMiddlewares()(ctx, permissive({}));

  const appliers: Record<ChatChainPlugin, () => unknown> = {
    reply: () => applyReply(ctx as never, configure(ReplyConfig, '@qqbot/reply')),
    'model-guard': () => applyModelGuard(ctx as never, {}),
    sticker: () => applySticker(ctx as never, configure(StickerConfig, '@qqbot/sticker', { stickerDir: createTemporaryDirectory('chat-chain-sticker-') })),
    attachment: () => applyAttachment(ctx as never, configure(AttachmentConfig, '@qqbot/attachment')),
    memory: () => applyMemory(ctx as never, configure(MemoryConfig, '@qqbot/memory')),
    'native-feature-chat': () => applyNativeFeatureChat(ctx as never, {}),
    'group-natural': () => applyGroupNatural(ctx as never, configure(GroupNaturalConfig, '@qqbot/triggers-group-natural')),
  };
  for (const plugin of plugins) appliers[plugin]();
  // Koishi enters an injected scope once every service it names is available.
  for (const scope of scopes) {
    if (scope.deps.every((dep) => Object.prototype.hasOwnProperty.call(ctx, dep))) scope.apply(ctx);
  }
  for (const event of ['ready', 'chatluna/chat-chain-added']) {
    for (const handler of events.get(event) ?? []) await handler();
  }

  return {
    levels: () => chain._graph.build().map((level) => level.map((middleware) => middleware.name)),
  };
}
