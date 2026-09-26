import './codex-oauth-bridge-fixture.js';
import { describe, expect, it, vi } from 'vitest';
import { createService, createTempDir, fakeJwt, writeCodexAuth } from './codex-oauth-bridge-fixture.js';

describe('codex oauth bridge helpers / responses', () => {
  it.each(['system', 'developer'])('preserves positional %s instructions and tool history in Codex requests', async (role) => {
    const dir = createTempDir();
    const accessToken = fakeJwt({ exp: Math.floor(Date.now() / 1000) + 3600, client_id: 'codex-client' });
    writeCodexAuth(dir, {
      auth_mode: 'chatgpt',
      tokens: {
        access_token: accessToken,
        refresh_token: 'refresh-token',
        account_id: 'acct-managed',
      },
    });
    const toolHistory = [
      { type: 'reasoning', id: 'rs_1', encrypted_content: 'encrypted', summary: [] },
      { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'lookup', arguments: '{}' },
      { type: 'function_call_output', call_id: 'call_1', output: 'found' },
    ];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe('https://chatgpt.com/backend-api/codex/responses');
      const body = JSON.parse(String(init?.body)) as Record<string, any>;
      expect(body.instructions).toBe('preexisting instructions\n\npersona instructions\n\nruntime contract');
      expect(body.input).toEqual([
        { role: 'user', content: [{ type: 'input_text', text: 'hello' }] },
        { role: 'assistant', content: [{ type: 'output_text', text: 'hi' }] },
        { role: 'developer', content: 'current turn metadata' },
        ...toolHistory,
      ]);
      expect(body.reasoning).toEqual({ effort: 'low' });
      expect(body.prompt_cache_key).toBe('conversation-stable');
      expect(body.include).toContain('reasoning.encrypted_content');
      expect(body.store).toBe(false);
      expect(body.stream).toBe(true);
      return new Response('{"ok":true}', {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const result = await createService(dir).proxyResponses({
      model: 'openai/gpt-5.5',
      instructions: 'preexisting instructions',
      reasoning: { effort: 'low' },
      prompt_cache_key: 'conversation-stable',
      input: [
        { role: 'system', content: 'persona instructions' },
        { role: 'developer', content: [{ type: 'input_text', text: 'runtime contract' }] },
        { role: 'user', content: [{ type: 'input_text', text: 'hello' }] },
        { role: 'assistant', content: [{ type: 'output_text', text: 'hi' }] },
        { role, content: 'current turn metadata' },
        ...toolHistory,
      ],
    });

    expect(result).toMatchObject({
      status: 200,
      body: '{"ok":true}',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('preserves HTTP detail errors for streaming=%s consumers', async (stream) => {
    const dir = createTempDir();
    writeCodexAuth(dir, {
      auth_mode: 'chatgpt',
      tokens: { access_token: fakeJwt({ exp: Math.floor(Date.now() / 1000) + 3600 }), refresh_token: 'refresh', account_id: 'acct' },
    });
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ detail: 'System messages are not allowed' }), {
      status: 400, headers: { 'content-type': 'application/json' },
    })) as typeof fetch;
    const result = await createService(dir).proxyResponses({ model: 'gpt-5.6-luna', input: [], stream });
    expect(result.status).toBe(400);
    expect(JSON.parse(result.body as string)).toEqual({
      detail: 'System messages are not allowed',
      error: { message: 'System messages are not allowed' },
    });
  });

  it('converts Codex SSE response streams into Responses JSON for ChatLuna', async () => {
    const dir = createTempDir();
    const accessToken = fakeJwt({ exp: Math.floor(Date.now() / 1000) + 3600, client_id: 'codex-client' });
    writeCodexAuth(dir, {
      auth_mode: 'chatgpt',
      tokens: {
        access_token: accessToken,
        refresh_token: 'refresh-token',
        account_id: 'acct-managed',
      },
    });
    const sse = [
      'event: response.created',
      'data: {"type":"response.created","response":{"id":"resp_sse","status":"in_progress","output":[]}}',
      '',
      'event: response.output_text.delta',
      'data: {"type":"response.output_text.delta","delta":"hello","output_index":1,"content_index":0}',
      '',
      'event: response.output_text.done',
      'data: {"type":"response.output_text.done","text":"hello","output_index":1,"content_index":0}',
      '',
      'event: response.completed',
      'data: {"type":"response.completed","response":{"id":"resp_sse","status":"completed","output":[],"usage":{"input_tokens":5,"output_tokens":2,"total_tokens":7}}}',
      '',
    ].join('\n');
    const fetchMock = vi.fn(async (url: string) => {
      expect(url).toBe('https://chatgpt.com/backend-api/codex/responses');
      return new Response(sse, {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const result = await createService(dir).proxyResponses({
      model: 'openai/gpt-5.5',
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'hello' }] }],
    });

    expect(result.status).toBe(200);
    expect(result.headers['content-type']).toContain('application/json');
    expect(result.body).not.toContain('event:');
    expect(JSON.parse(await new Response(result.body).text())).toMatchObject({
      id: 'resp_sse',
      status: 'completed',
      output: [
        {
          type: 'message',
          content: [{ type: 'output_text', text: 'hello' }],
        },
      ],
    });
  });

  it('forwards the first SSE chunk before completion and propagates cancellation', async () => {
    const dir = createTempDir();
    writeCodexAuth(dir, {
      auth_mode: 'chatgpt', tokens: {
        access_token: fakeJwt({ exp: Math.floor(Date.now() / 1000) + 3600, client_id: 'codex-client' }),
        refresh_token: 'refresh-token', account_id: 'acct-managed',
      }
    });
    let source!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({ start(controller) { source = controller; } });
    let upstreamSignal: AbortSignal | undefined;
    globalThis.fetch = vi.fn(async (_url, init) => {
      upstreamSignal = init?.signal as AbortSignal;
      return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
    }) as typeof fetch;
    const controller = new AbortController();
    const result = await createService(dir).proxyResponses({ model: 'gpt-5.5', stream: true, input: [] }, controller.signal);
    expect(result.body).toBeInstanceOf(ReadableStream);
    const reader = (result.body as ReadableStream<Uint8Array>).getReader();
    const delta = 'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"hello"}\n\n';
    source.enqueue(new TextEncoder().encode(delta));
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(delta);
    controller.abort(new Error('client disconnected'));
    expect(upstreamSignal?.aborted).toBe(true);
    source.close();
    reader.releaseLock();
  });

  it('reports a client disconnect as a cancellation instead of an authorization failure', async () => {
    const dir = createTempDir();
    writeCodexAuth(dir, {
      auth_mode: 'chatgpt', tokens: {
        access_token: fakeJwt({ exp: Math.floor(Date.now() / 1000) + 3600, client_id: 'codex-client' }),
        refresh_token: 'refresh-token', account_id: 'acct-managed',
      }
    });
    const controller = new AbortController();
    globalThis.fetch = vi.fn(async (_url, init) => {
      controller.abort();
      throw (init?.signal as AbortSignal).reason;
    }) as typeof fetch;

    const result = await createService(dir).proxyResponses({ model: 'gpt-5.5', stream: true, input: [] }, controller.signal);

    expect(result.status).toBe(499);
    expect(JSON.parse(result.body as string)).toMatchObject({ error: { code: 'client_closed_request' } });
  });

  it.each([undefined, 'application/json'])('detects an SSE stream with content type %s before completion', async (contentType) => {
    const dir = createTempDir();
    writeCodexAuth(dir, {
      auth_mode: 'chatgpt', tokens: {
        access_token: fakeJwt({ exp: Math.floor(Date.now() / 1000) + 3600, client_id: 'codex-client' }),
        refresh_token: 'refresh-token', account_id: 'acct-managed',
      }
    });
    let source!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({ start(controller) { source = controller; } });
    let upstreamSignal: AbortSignal | undefined;
    globalThis.fetch = vi.fn(async (_url, init) => {
      upstreamSignal = init?.signal as AbortSignal;
      return new Response(stream, { headers: contentType ? { 'content-type': contentType } : {} });
    }) as typeof fetch;
    const controller = new AbortController();
    source.enqueue(new TextEncoder().encode('ev'));
    source.enqueue(new TextEncoder().encode('ent: response.created\ndata: {}\n\n'));
    const result = await createService(dir).proxyResponses({ model: 'gpt-5.5', stream: true, input: [] }, controller.signal);
    expect(result.body).toBeInstanceOf(ReadableStream);
    const reader = (result.body as ReadableStream<Uint8Array>).getReader();
    expect(result.headers['content-type']).toBe('text/event-stream');
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('ev');
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('response.created');
    const delta = 'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"hello"}\n\n';
    source.enqueue(new TextEncoder().encode(delta));
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(delta);
    controller.abort(new Error('client disconnected'));
    expect(upstreamSignal?.aborted).toBe(true);
    source.close();
    reader.releaseLock();
  });

  it('reports interrupted Codex response bodies as retryable proxy transport failures', async () => {
    const dir = createTempDir();
    const accessToken = fakeJwt({ exp: Math.floor(Date.now() / 1000) + 3600, client_id: 'codex-client' });
    writeCodexAuth(dir, {
      auth_mode: 'chatgpt',
      tokens: {
        access_token: accessToken,
        refresh_token: 'refresh-token',
        account_id: 'acct-managed',
      },
    });
    vi.stubEnv('HTTPS_PROXY', 'http://127.0.0.1:7897');
    vi.stubEnv('https_proxy', '');
    vi.stubEnv('ALL_PROXY', '');
    vi.stubEnv('all_proxy', '');
    vi.stubEnv('NO_PROXY', '');
    vi.stubEnv('no_proxy', '');
    const socketError = Object.assign(new Error('other side closed'), {
      code: 'UND_ERR_SOCKET',
    });
    const terminated = Object.assign(new TypeError('terminated'), {
      cause: socketError,
    });
    const response = new Response(null, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
    });
    vi.spyOn(response, 'text').mockRejectedValue(terminated);
    globalThis.fetch = vi.fn(async () => response) as typeof fetch;

    const result = await createService(dir).proxyResponses({
      model: 'openai/gpt-5.5',
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'hello' }] }],
    });
    const error = JSON.parse(await new Response(result.body).text()).error;

    expect(result.status).toBe(502);
    expect(error).toMatchObject({
      type: 'upstream_error',
      code: 'upstream_transport_error',
    });
    expect(error.message).toContain('Codex Responses 响应体读取失败');
    expect(error.message).toContain('UND_ERR_SOCKET');
    expect(error.message).toContain('other side closed');
    expect(error.message).toContain('url=https://chatgpt.com/backend-api/codex/responses');
    expect(error.message).toContain('proxy=http://127.0.0.1:7897/');
    expect(result.body).not.toContain(accessToken);
  });

  it('repairs partially populated completed output with final Codex SSE text', async () => {
    const dir = createTempDir();
    const accessToken = fakeJwt({ exp: Math.floor(Date.now() / 1000) + 3600, client_id: 'codex-client' });
    writeCodexAuth(dir, {
      auth_mode: 'chatgpt',
      tokens: {
        access_token: accessToken,
        refresh_token: 'refresh-token',
        account_id: 'acct-managed',
      },
    });
    const sse = [
      'event: response.output_text.done',
      'data: {"type":"response.output_text.done","text":"hello","output_index":0,"content_index":0}',
      '',
      'event: response.completed',
      'data: {"type":"response.completed","response":{"id":"resp_partial","status":"completed","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"hel"}]}]}}',
      '',
    ].join('\n');
    globalThis.fetch = vi.fn(async () => new Response(sse, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
    })) as typeof fetch;

    const result = await createService(dir).proxyResponses({
      model: 'openai/gpt-5.5',
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'hello' }] }],
    });

    expect(JSON.parse(await new Response(result.body).text())).toMatchObject({
      id: 'resp_partial',
      output: [
        {
          type: 'message',
          content: [{ type: 'output_text', text: 'hello' }],
        },
      ],
    });
  });

  it('preserves streamed Codex function calls when completed output is empty', async () => {
    const dir = createTempDir();
    const accessToken = fakeJwt({ exp: Math.floor(Date.now() / 1000) + 3600, client_id: 'codex-client' });
    writeCodexAuth(dir, {
      auth_mode: 'chatgpt',
      tokens: {
        access_token: accessToken,
        refresh_token: 'refresh-token',
        account_id: 'acct-managed',
      },
    });
    const sse = [
      'event: response.output_item.done',
      'data: {"type":"response.output_item.done","output_index":0,"item":{"type":"function_call","id":"fc_1","call_id":"call_1","name":"search","arguments":"{\\"q\\":\\"sakiko\\"}","status":"completed"}}',
      '',
      'event: response.completed',
      'data: {"type":"response.completed","response":{"id":"resp_tool","status":"completed","output":[]}}',
      '',
    ].join('\n');
    globalThis.fetch = vi.fn(async () => new Response(sse, {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    })) as typeof fetch;

    const result = await createService(dir).proxyResponses({
      model: 'openai/gpt-5.5',
      tools: [{ type: 'function', name: 'search', parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] } }],
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'search sakiko' }] }],
    });

    expect(JSON.parse(await new Response(result.body).text())).toMatchObject({
      id: 'resp_tool',
      output: [
        {
          type: 'function_call',
          call_id: 'call_1',
          name: 'search',
          arguments: '{"q":"sakiko"}',
        },
      ],
    });
  });

  it('rejects old Codex OAuth state without ChatGPT account id before proxying upstream', async () => {
    const dir = createTempDir();
    const accessToken = fakeJwt({ exp: Math.floor(Date.now() / 1000) + 3600, client_id: 'codex-client' });
    writeCodexAuth(dir, {
      auth_mode: 'chatgpt',
      tokens: {
        access_token: accessToken,
        refresh_token: 'refresh-token',
      },
    });
    const fetchMock = vi.fn(async () => new Response('{"unexpected":true}', {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    }));
    globalThis.fetch = fetchMock as typeof fetch;

    const service = createService(dir);
    const status = await service.getAdminStatus({ probe: true });
    const result = await service.proxyResponses({
      model: 'openai/gpt-5.5',
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'hello' }] }],
    });

    expect(status).toMatchObject({
      authKind: 'codex_oauth',
      authStatus: 'error',
    });
    expect(status.authError).toContain('ChatGPT account id');
    expect(result.status).toBe(401);
    expect(result.body).toContain('ChatGPT account id');
    expect(result.body).not.toContain(accessToken);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
