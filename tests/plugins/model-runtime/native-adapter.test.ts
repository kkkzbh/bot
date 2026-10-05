vi.mock('koishi', async () => { const { createRequire } = await import('node:module'); return createRequire(process.cwd() + '/package.json')('koishi'); });
import '../../../src/plugins/shared/chatluna-init.js';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { expect, it, vi } from 'vitest';
import { HumanMessage } from '@langchain/core/messages';
import { registerNativeModels } from '../../../src/plugins/model-runtime/native-adapter.js';
import { canonicalModelName, type ModelDefinition } from '../../../src/plugins/model-config/index.js';
const require = createRequire(process.cwd() + '/package.json');

it.each(['responses', 'chat_completions'] as const)('uses upstream adapter over HTTP for %s and unregisters its models', async mode => {
  const requests: any[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString());
    requests.push({ path: req.url, body });
    if (req.url === '/v1/responses') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ id: 'response', object: 'response', status: 'completed', output: [{ id: 'msg', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'native ok', annotations: [] }] }] }));
    } else {
      res.setHeader('content-type', 'text/event-stream');
      res.end('data: '+JSON.stringify({ id: 'chat', choices: [{ index: 0, delta: { role: 'assistant', content: 'native ok' }, finish_reason: null }] })+'\n\ndata: [DONE]\n\n');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { Context } = require('koishi');
  const { PlatformService } = require('koishi-plugin-chatluna/llm-core/platform/service');
  const ctx = new Context();
  const platform = new PlatformService(ctx);
  ctx.provide('chatluna', {
    platform, currentConfig: { isLog: false },
    installPlugin: () => {},
    uninstallPlugin: (plugin: any) => platform.unregisterClient(plugin.platformName),
  });
  const model: ModelDefinition = {
    id: 'profile', displayName: 'Model', connectionId: 'test', transportModel: 'provider/model',
    contextSize: 8192, timeoutMs: 2000, requestMode: mode, structuredOutputProtocol: 'chat_reply_v1',
    capabilities: { tools: true, vision: false, structuredOutput: false }, requestDefaults: { temperature: 0.4, reasoningEffort: 'high' },
  };
  try {
    const registration = registerNativeModels(ctx, 'test', { baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`, apiKey: 'test' }, [model]);
    await ctx.start();
    const name = canonicalModelName({ id: 'test' }, model);
    const slash = name.indexOf('/');
    const client = (await platform.getClient(name.slice(0, slash))).value;
    const reply = await client.createModel(name.slice(slash + 1)).invoke([new HumanMessage('hello')]);
    expect(reply.content).toBe('native ok');
    expect(requests).toHaveLength(1);
    expect(requests[0].path).toBe(mode === 'responses' ? '/v1/responses' : '/v1/chat/completions');
    expect(requests[0].body.model).toBe('provider/model');
    expect(requests[0].body.temperature).toBe(0.4);
    expect(JSON.stringify(requests[0].body)).not.toContain('qqbot_');
    expect(mode === 'responses' ? requests[0].body.reasoning.effort : requests[0].body.reasoning_effort).toBe('high');
    await registration.dispose();
    expect(platform.findModel(name).value).toBeNull();
  } finally { await ctx.stop(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});
