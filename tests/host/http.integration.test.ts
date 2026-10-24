import { mkdirSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WEB_CHANNEL, WebChannel } from '../../src/host/channels/web.js';
import { createHttpServer } from '../../src/host/http.js';
import { createTemporaryDirectory } from '../support/temporary-directory.js';
import { ScriptedModel, createRuntime, held, say } from '../core/fixtures.js';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) {
        await cleanup();
    }
});

async function startHost(model: ScriptedModel) {
    const webDir = createTemporaryDirectory('core-web-');
    mkdirSync(join(webDir, 'assets'));
    writeFileSync(join(webDir, 'index.html'), '<title>shell</title>');
    writeFileSync(join(webDir, 'assets', 'app.js'), 'console.log(1)');
    const { runtime } = createRuntime(model, {
        channels: { [WEB_CHANNEL]: new WebChannel({ id: 'web', name: '网页访客', notes: '' }) },
    });
    const server: Server = createHttpServer({ runtime, webDir, logError: () => {} });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(async () => {
        await runtime.stop();
        await new Promise((resolve) => {
            server.close(resolve);
            server.closeAllConnections();
        });
    });
    return { runtime, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

/** Collects `update` frames from the SSE stream until `count` have arrived. */
async function readUpdates(
    base: string,
    count: number,
    trigger: () => Promise<unknown>,
): Promise<any[]> {
    const controller = new AbortController();
    const response = await fetch(`${base}/api/agent/v1/stream`, { signal: controller.signal });
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    const updates: any[] = [];
    let buffer = '';
    await trigger();
    while (updates.length < count) {
        const { value, done } = await reader.read();
        if (done) {
            break;
        }
        buffer += value;
        let boundary: number;
        while ((boundary = buffer.indexOf('\n\n')) >= 0) {
            const frame = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            const data = frame.split('\n').find((line) => line.startsWith('data: '));
            if (frame.startsWith('event: update') && data) {
                updates.push(JSON.parse(data.slice(6)));
            }
        }
    }
    controller.abort();
    return updates;
}

function postMessage(base: string, text: string, headers: Record<string, string> = {}) {
    return fetch(`${base}/api/agent/v1/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify({ text, clientMessageId: crypto.randomUUID() }),
    });
}

describe('qqbot-core HTTP API', () => {
    it('streams the reply to a web message and records the page acknowledgement', async () => {
        const { base, runtime } = await startHost(new ScriptedModel().respond(say('你好呀')));

        const updates = await readUpdates(base, 5, async () => {
            expect((await postMessage(base, '你好')).status).toBe(202);
        });
        await runtime.idle();

        expect(updates.map((update) => update.type)).toEqual([
            'event',
            'run',
            'event',
            'outbound',
            'run',
        ]);
        expect(updates[0].item.event.claimedAt).toBeNull();
        expect(updates[2].item.event.claimedRunId).toBe(updates[1].run.id);
        const outbound = updates[3].item.outbound;
        expect(outbound).toMatchObject({ text: '你好呀', status: 'intent' });

        const ack = await fetch(`${base}/api/agent/v1/outbound/${outbound.id}/ack`, {
            method: 'POST',
        });
        expect(ack.status).toBe(200);
        const conversation = await (await fetch(`${base}/api/agent/v1/conversation`)).json();
        expect(
            conversation.items.map((item: any) =>
                item.type === 'event'
                    ? item.event.text
                    : `${item.outbound.text}:${item.outbound.status}`,
            ),
        ).toEqual(['你好', '你好呀:delivered']);

        const { activities } = await (await fetch(`${base}/api/agent/v1/activities`)).json();
        expect(activities).toMatchObject([{ status: 'completed', title: '你好', runs: 1 }]);
        const detail = await (
            await fetch(`${base}/api/agent/v1/activities/${activities[0].id}`)
        ).json();
        expect(detail.runs[0].trigger.text).toBe('你好');
        expect(detail.runs[0].steps.map((step: any) => step.kind)).toEqual(['model', 'tool']);
    });

    it.each([
        ['another origin', { origin: 'http://evil.example' }, 403, 'forbidden_origin'],
        ['a form content type', { 'content-type': 'text/plain' }, 415, 'unsupported_media_type'],
    ])('rejects a message from %s', async (_case, headers, status, code) => {
        const { base } = await startHost(new ScriptedModel());

        const response = await postMessage(base, '你好', headers);

        expect(response.status).toBe(status);
        expect((await response.json()).error.code).toBe(code);
    });

    it('stops the active run on request', async () => {
        const reply = held(say('不会发出'));
        const model = new ScriptedModel().respond(reply.responder);
        const { base, runtime } = await startHost(model);

        expect((await postMessage(base, '写一篇长文')).status).toBe(202);
        await vi.waitFor(() => expect(model.requests).toHaveLength(1));
        const stopped = await fetch(`${base}/api/agent/v1/interrupt`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
        });
        await runtime.idle();

        expect(await stopped.json()).toEqual({ interrupted: true });
        const { activities } = await (await fetch(`${base}/api/agent/v1/activities`)).json();
        expect(activities[0]).toMatchObject({ status: 'interrupted' });
    });

    it('rejects an empty message', async () => {
        const { base } = await startHost(new ScriptedModel());

        const response = await postMessage(base, '   ');

        expect(response.status).toBe(400);
        expect((await response.json()).error.code).toBe('invalid_body');
    });

    it('serves the app shell for pages and 404 for missing assets', async () => {
        const { base } = await startHost(new ScriptedModel());

        expect(await (await fetch(`${base}/agent/activity`)).text()).toBe('<title>shell</title>');
        expect((await fetch(`${base}/agent/assets/app.js`)).headers.get('content-type')).toContain(
            'text/javascript',
        );
        expect((await fetch(`${base}/agent/assets/missing.js`)).status).toBe(404);
        expect((await fetch(`${base}/agent/%2e%2e%2f%2e%2e%2fpackage.json`)).status).toBe(403);
        expect((await fetch(`${base}/`, { redirect: 'manual' })).headers.get('location')).toBe(
            '/agent/',
        );
    });

    it('stores an uploaded file, attaches it to a message and serves it back sandboxed', async () => {
        const model = new ScriptedModel().respond(say('收到'));
        const { base, runtime } = await startHost(model);
        const html = '<script>alert(1)</script>';

        const upload = await fetch(`${base}/api/agent/v1/files`, {
            method: 'POST',
            headers: {
                'content-type': 'text/html',
                'x-file-name': encodeURIComponent('页面.html'),
            },
            body: html,
        });
        const { file } = await upload.json();
        const sent = await fetch(`${base}/api/agent/v1/messages`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text: '', attachments: [file.id], clientMessageId: 'up-1' }),
        });
        await runtime.idle();
        const served = await fetch(`${base}/api/agent/v1/files/${file.id}`);

        expect(upload.status).toBe(201);
        expect(file).toMatchObject({ name: '页面.html', mime: 'text/html', size: html.length });
        expect(sent.status).toBe(202);
        expect((await sent.json()).event.attachments).toEqual([file]);
        expect(served.headers.get('content-security-policy')).toBe('sandbox');
        expect(served.headers.get('x-content-type-options')).toBe('nosniff');
        expect(served.headers.get('content-disposition')).toBe(
            `attachment; filename*=UTF-8''${encodeURIComponent('页面.html')}`,
        );
        expect(await served.text()).toBe(html);
    });

    it('rejects a message that refers to a file that was never uploaded', async () => {
        const { base } = await startHost(new ScriptedModel());

        const response = await fetch(`${base}/api/agent/v1/messages`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                text: '看这个',
                attachments: ['f_00000000'],
                clientMessageId: 'x',
            }),
        });

        expect(response.status).toBe(400);
        expect((await response.json()).error.code).toBe('unknown_file');
    });
});
