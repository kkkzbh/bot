import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { ModelInvocationError, type ModelRequest } from '../../src/core/model.js';
import { OpenAiChatModel } from '../../src/host/model/openai-chat.js';

const servers: Server[] = [];

afterEach(async () => {
    await Promise.all(
        servers.splice(0).map(
            (server) =>
                new Promise((resolve) => {
                    server.close(resolve);
                    server.closeAllConnections();
                }),
        ),
    );
});

async function serve(
    handler: (body: any, req: IncomingMessage, res: ServerResponse) => void,
): Promise<string> {
    const server = createServer(async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
            chunks.push(chunk as Buffer);
        }
        handler(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'), req, res);
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
}

const REQUEST: ModelRequest = {
    messages: [
        { role: 'system', content: '系统' },
        { role: 'user', content: '你好' },
        {
            role: 'assistant',
            content: null,
            toolCalls: [{ id: 'c1', name: 'send', arguments: '{"text":"在"}' }],
        },
        { role: 'tool', toolCallId: 'c1', content: '已发送' },
    ],
    tools: [{ name: 'send', description: '发送', parameters: { type: 'object', properties: {} } }],
    maxOutputTokens: 256,
};

function failure(promise: Promise<unknown>): Promise<ModelInvocationError['failure']> {
    return promise.then(
        () => {
            throw new Error('expected the call to fail');
        },
        (error) => {
            expect(error).toBeInstanceOf(ModelInvocationError);
            return (error as ModelInvocationError).failure;
        },
    );
}

describe('OpenAI-compatible chat model', () => {
    it('sends tools and tool history in the wire format and parses tool calls and usage', async () => {
        let received: any;
        let authorization: string | undefined;
        const baseUrl = await serve((body, req, res) => {
            received = body;
            authorization = req.headers.authorization;
            res.setHeader('content-type', 'application/json');
            res.end(
                JSON.stringify({
                    choices: [
                        {
                            finish_reason: 'tool_calls',
                            message: {
                                content: null,
                                tool_calls: [
                                    {
                                        id: 'c2',
                                        type: 'function',
                                        function: { name: 'note_write', arguments: '{"text":"x"}' },
                                    },
                                ],
                            },
                        },
                    ],
                    usage: {
                        prompt_tokens: 120,
                        completion_tokens: 8,
                        prompt_tokens_details: { cached_tokens: 96 },
                    },
                }),
            );
        });
        const model = new OpenAiChatModel({
            baseUrl,
            model: 'test-model',
            apiKey: 'k',
            timeoutMs: 5000,
        });

        const response = await model.complete(REQUEST, new AbortController().signal);

        expect(received).toMatchObject({
            model: 'test-model',
            max_tokens: 256,
            tool_choice: 'auto',
            tools: [{ type: 'function', function: { name: 'send', description: '发送' } }],
            messages: [
                { role: 'system', content: '系统' },
                { role: 'user', content: '你好' },
                {
                    role: 'assistant',
                    content: null,
                    tool_calls: [
                        {
                            id: 'c1',
                            type: 'function',
                            function: { name: 'send', arguments: '{"text":"在"}' },
                        },
                    ],
                },
                { role: 'tool', tool_call_id: 'c1', content: '已发送' },
            ],
        });
        expect(authorization).toBe('Bearer k');
        expect(response).toEqual({
            text: null,
            toolCalls: [{ id: 'c2', name: 'note_write', arguments: '{"text":"x"}' }],
            usage: { inputTokens: 120, outputTokens: 8, cachedInputTokens: 96 },
            finishReason: 'tool_calls',
        });
    });

    it('reports the HTTP status and provider error code', async () => {
        const baseUrl = await serve((_body, _req, res) => {
            res.statusCode = 401;
            res.end(
                JSON.stringify({
                    error: { type: 'auth_error', code: 'login_expired', message: '登录已过期' },
                }),
            );
        });
        const model = new OpenAiChatModel({ baseUrl, model: 'm', timeoutMs: 5000 });

        expect(await failure(model.complete(REQUEST, new AbortController().signal))).toEqual({
            stage: 'http',
            status: 401,
            providerCode: 'login_expired',
            message: '模型服务返回错误：登录已过期',
        });
    });

    it.each([
        ['invalid JSON', 'not json', '模型响应不是合法 JSON'],
        ['a missing message', JSON.stringify({ choices: [] }), '模型响应缺少 choices[0].message'],
    ])('rejects a response with %s', async (_case, payload, message) => {
        const baseUrl = await serve((_body, _req, res) => res.end(payload));
        const model = new OpenAiChatModel({ baseUrl, model: 'm', timeoutMs: 5000 });

        expect(await failure(model.complete(REQUEST, new AbortController().signal))).toEqual({
            stage: 'parse',
            message,
        });
    });

    it('reports a timeout separately from cancellation', async () => {
        const baseUrl = await serve(() => {});
        const model = new OpenAiChatModel({ baseUrl, model: 'm', timeoutMs: 50 });

        expect(await failure(model.complete(REQUEST, new AbortController().signal))).toEqual({
            stage: 'timeout',
            message: '模型服务 50 ms 内没有响应',
        });

        const controller = new AbortController();
        const cancelled = model.complete(REQUEST, controller.signal);
        controller.abort();
        await expect(cancelled).rejects.not.toBeInstanceOf(ModelInvocationError);
    });

    it('reports an unreachable service as a request failure', async () => {
        const probe = createServer();
        await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
        const { port } = probe.address() as AddressInfo;
        await new Promise((resolve) => probe.close(resolve));
        const model = new OpenAiChatModel({
            baseUrl: `http://127.0.0.1:${port}/v1`,
            model: 'm',
            timeoutMs: 5000,
        });

        const result = await failure(model.complete(REQUEST, new AbortController().signal));
        expect(result.stage).toBe('request');
        expect(result.message).toMatch(/^无法连接模型服务：.*ECONNREFUSED/);
    });

    it('sends image parts as image_url entries and keeps the surrounding text', async () => {
        let received: any;
        const baseUrl = await serve((body, _req, res) => {
            received = body;
            res.setHeader('content-type', 'application/json');
            res.end(
                JSON.stringify({
                    choices: [{ message: { content: '看到了' }, finish_reason: 'stop' }],
                    usage: { prompt_tokens: 300, completion_tokens: 3 },
                }),
            );
        });
        const model = new OpenAiChatModel({
            baseUrl,
            model: 'vision-model',
            timeoutMs: 5000,
            imageUrl: async (part) => `data:${part.mime};base64,${part.fileId}`,
        });

        await model.complete(
            {
                messages: [
                    {
                        role: 'user',
                        content: [
                            { type: 'text', text: '[10:00] 看图' },
                            { type: 'image', fileId: 'f_11111111', mime: 'image/png' },
                        ],
                    },
                    {
                        role: 'assistant',
                        content: null,
                        toolCalls: [{ id: 'c1', name: 'read', arguments: '{"file":"a.jpg"}' }],
                    },
                    {
                        role: 'tool',
                        toolCallId: 'c1',
                        content: [
                            { type: 'text', text: '图片 f_22222222' },
                            { type: 'image', fileId: 'f_22222222', mime: 'image/jpeg' },
                        ],
                    },
                ],
                tools: [],
            },
            new AbortController().signal,
        );

        expect(received.messages).toEqual([
            {
                role: 'user',
                content: [
                    { type: 'text', text: '[10:00] 看图' },
                    { type: 'image_url', image_url: { url: 'data:image/png;base64,f_11111111' } },
                ],
            },
            {
                role: 'assistant',
                content: null,
                tool_calls: [
                    {
                        id: 'c1',
                        type: 'function',
                        function: { name: 'read', arguments: '{"file":"a.jpg"}' },
                    },
                ],
            },
            {
                role: 'tool',
                tool_call_id: 'c1',
                content: [
                    { type: 'text', text: '图片 f_22222222' },
                    { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,f_22222222' } },
                ],
            },
        ]);
    });
});
