import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { contentText, type ModelMessage, type ModelRequest } from '../../../src/core/model.js';
import { ScriptedModel, createRuntime, personSays, reply, say, toolCall } from '../fixtures.js';

/** 1×1 的 PNG。 */
const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
);
/** 只有文件头的 PDF。 */
const PDF = Buffer.from('%PDF-1.7\n%%EOF\n');

/**
 * 取出某次请求里最后一条工具结果。
 *
 * @param request - 模型收到的请求。
 * @returns 工具结果消息。
 */
function lastToolResult(request: ModelRequest): Extract<ModelMessage, { role: 'tool' }> {
    const message = [...request.messages].reverse().find((item) => item.role === 'tool');
    if (!message || message.role !== 'tool') {
        throw new Error('request has no tool result');
    }
    return message;
}

/**
 * 发一条消息并等运行结束。
 *
 * @param runtime - 运行时。
 * @param text - 消息正文。
 */
async function answer(runtime: ReturnType<typeof createRuntime>['runtime'], text: string) {
    personSays(runtime, text);
    await runtime.idle();
}

describe('multimodal send', () => {
    it('delivers text, images, files and HTML cards in order and registers workspace files', async () => {
        const model = new ScriptedModel().respond(
            reply(
                toolCall('send', {
                    messages: [
                        '图表和报告都在这里：',
                        { type: 'image', file: 'out/chart.png', caption: '本周趋势' },
                        { type: 'file', file: 'out/report.pdf' },
                        { type: 'html', title: '本周安排', html: '<p>周四交报告</p>' },
                    ],
                    end_turn: true,
                }),
            ),
        );
        const { runtime, channel, workspace } = createRuntime(model);
        mkdirSync(join(workspace, 'out'), { recursive: true });
        writeFileSync(join(workspace, 'out', 'chart.png'), PNG);
        writeFileSync(join(workspace, 'out', 'report.pdf'), PDF);

        await answer(runtime, '把周报发我');

        expect(
            channel.delivered.map((outbound) => ({
                kind: outbound.kind,
                text: outbound.text,
                title: outbound.title,
                file: outbound.file && {
                    name: outbound.file.name,
                    mime: outbound.file.mime,
                    source: outbound.file.source,
                },
            })),
        ).toEqual([
            { kind: 'text', text: '图表和报告都在这里：', title: null, file: null },
            {
                kind: 'image',
                text: '本周趋势',
                title: null,
                file: { name: 'chart.png', mime: 'image/png', source: 'workspace' },
            },
            {
                kind: 'file',
                text: '',
                title: null,
                file: { name: 'report.pdf', mime: 'application/pdf', source: 'workspace' },
            },
            { kind: 'html', text: '<p>周四交报告</p>', title: '本周安排', file: null },
        ]);
    });

    it.each([
        {
            name: 'a file that does not exist',
            item: { type: 'image', file: 'missing.png' },
            reason: '第 2 条：找不到文件 missing.png。',
        },
        {
            name: 'a PDF sent as an image',
            item: { type: 'image', file: 'report.pdf' },
            reason: '第 2 条：report.pdf 是 application/pdf，不是图片，请改用 type: "file"。',
        },
        {
            name: 'an unknown file id',
            item: { type: 'file', file: 'f_00000000' },
            reason: '第 2 条：文件库里没有 f_00000000。',
        },
    ])('sends nothing when the batch contains $name', async ({ item, reason }) => {
        const model = new ScriptedModel().respond(
            reply(toolCall('send', { messages: ['先看文字', item], end_turn: true })),
            say('改好了'),
        );
        const { runtime, channel, workspace } = createRuntime(model);
        writeFileSync(join(workspace, 'report.pdf'), PDF);

        await answer(runtime, '发我');

        expect(contentText(lastToolResult(model.requests[1]!).content)).toBe(
            `工具 send 执行失败：${reason}`,
        );
        expect(channel.delivered.map((outbound) => outbound.text)).toEqual(['改好了']);
    });

    it('refuses more than ten images and files in one send', async () => {
        const items = Array.from({ length: 11 }, () => ({ type: 'image', file: 'a.png' }));
        const model = new ScriptedModel().respond(
            reply(toolCall('send', { messages: items, end_turn: true })),
            say('分开发'),
        );
        const { runtime, channel, workspace } = createRuntime(model);
        writeFileSync(join(workspace, 'a.png'), PNG);

        await answer(runtime, '发图');

        expect(contentText(lastToolResult(model.requests[1]!).content)).toBe(
            '工具 send 执行失败：一次最多发 10 张图片或文件，这次有 11 个。',
        );
        expect(channel.delivered.map((outbound) => outbound.kind)).toEqual(['text']);
    });
});

describe('received attachments', () => {
    it('hands received images to the model as image parts with a reference label', async () => {
        const model = new ScriptedModel().respond(say('看到了'));
        const { runtime, files } = createRuntime(model);
        const photo = await files.put({ name: 'photo.png', bytes: PNG, source: 'upload' });
        const pdf = await files.put({ name: '合同.pdf', bytes: PDF, source: 'upload' });

        runtime.receiveMessage({
            channel: 'web',
            text: '看看这个',
            attachments: [photo.id, pdf.id],
            clientMessageId: 'with-files',
        });
        await runtime.idle();

        const received = model.requests[0]!.messages.at(-1)!;
        expect(received.role).toBe('user');
        expect(received.content).toEqual([
            {
                type: 'text',
                text: expect.stringMatching(
                    new RegExp(
                        `看看这个\\n\\[图片 ${photo.id}，photo\\.png，${PNG.length} B\\]\\n\\[文件 ${pdf.id}，合同\\.pdf，${PDF.length} B\\]$`,
                    ),
                ),
            },
            { type: 'image', fileId: photo.id, mime: 'image/png' },
        ]);
    });
});

describe('file library', () => {
    it('reuses the record when the same content is registered under the same name', async () => {
        const { files } = createRuntime(new ScriptedModel());

        const first = await files.put({ name: 'a.png', bytes: PNG, source: 'workspace' });
        const again = await files.put({ name: 'a.png', bytes: PNG, source: 'task' });
        const renamed = await files.put({ name: 'b.png', bytes: PNG, source: 'workspace' });

        expect(again).toEqual(first);
        expect(renamed.id).not.toBe(first.id);
        expect(renamed.sha256).toBe(first.sha256);
    });
});

describe('workspace tools', () => {
    it('shows an image read from the workspace to the model', async () => {
        const model = new ScriptedModel().respond(
            reply(toolCall('read', { file: 'shot.png' })),
            say('图里是一个点'),
        );
        const { runtime, workspace } = createRuntime(model);
        writeFileSync(join(workspace, 'shot.png'), PNG);

        await answer(runtime, '看下截图');

        const result = lastToolResult(model.requests[1]!);
        expect(result.content).toEqual([
            { type: 'text', text: expect.stringMatching(/^图片 f_[0-9a-f]{8}，shot\.png，/) },
            { type: 'image', fileId: expect.stringMatching(/^f_/), mime: 'image/png' },
        ]);
    });

    it('reads text in pages and says where to continue', async () => {
        const model = new ScriptedModel().respond(
            reply(toolCall('read', { file: 'notes.txt', offset: 2, limit: 2 })),
            say('读完了'),
        );
        const { runtime, workspace } = createRuntime(model);
        writeFileSync(join(workspace, 'notes.txt'), 'a\nb\nc\nd\ne');

        await answer(runtime, '读一下');

        expect(lastToolResult(model.requests[1]!).content).toBe(
            'b\nc\n\n[第 2–3 行，共 5 行。接着读用 offset=4。]',
        );
    });

    it('copies a received binary file into the workspace for bash to convert', async () => {
        const model = new ScriptedModel();
        const { runtime, files, workspace } = createRuntime(model);
        const pdf = await files.put({ name: '合同.pdf', bytes: PDF, source: 'upload' });
        model.respond(reply(toolCall('read', { file: pdf.id })), say('我转一下'));

        await answer(runtime, '看合同');

        const target = join(workspace, 'files', `${pdf.id}-合同.pdf`);
        expect(lastToolResult(model.requests[1]!).content).toBe(
            `合同.pdf 是 application/pdf（${PDF.length} B），已复制到 ${target}。请用 bash 转换后再读，例如 pdftotext、pandoc、libreoffice --convert-to。`,
        );
        expect(readFileSync(target)).toEqual(PDF);
    });

    it('writes and edits files, and rejects an ambiguous edit without changing the file', async () => {
        const model = new ScriptedModel().respond(
            reply(
                toolCall('write', { file: 'draft/plan.md', content: '# 计划\n- 周一\n- 周一\n' }),
            ),
            reply(
                toolCall('edit', {
                    file: 'draft/plan.md',
                    edits: [{ oldText: '- 周一', newText: '- 周二' }],
                }),
            ),
            reply(
                toolCall('edit', {
                    file: 'draft/plan.md',
                    edits: [{ oldText: '# 计划', newText: '# 本周计划' }],
                }),
            ),
            say('改好了'),
        );
        const { runtime, workspace } = createRuntime(model);

        await answer(runtime, '写个计划');

        expect(contentText(lastToolResult(model.requests[2]!).content)).toBe(
            '工具 edit 执行失败：第 1 处的 oldText 出现了不止一次，请多带一些上下文。',
        );
        expect(readFileSync(join(workspace, 'draft', 'plan.md'), 'utf8')).toBe(
            '# 本周计划\n- 周一\n- 周一\n',
        );
    });

    it('runs bash in the workspace with the given environment and reports the exit code', async () => {
        const model = new ScriptedModel().respond(
            reply(
                toolCall('bash', {
                    command: 'pwd; echo "key=${QQBOT_CORE_MODEL_API_KEY:-none}"; exit 3',
                }),
            ),
            say('跑完了'),
        );
        const { runtime, workspace } = createRuntime(model, {
            shellEnv: { PATH: process.env.PATH },
        });

        await answer(runtime, '跑一下');

        expect(lastToolResult(model.requests[1]!).content).toMatch(
            new RegExp(`^${workspace}\\nkey=none\\n\\[退出码 3，用时 \\d+\\.\\d 秒\\]$`),
        );
    });

    it('ends a bash command that runs past its timeout', async () => {
        const model = new ScriptedModel().respond(
            reply(toolCall('bash', { command: 'echo start; sleep 30', timeout: 1 })),
            say('超时了'),
        );
        const { runtime } = createRuntime(model, { shellEnv: { PATH: process.env.PATH } });

        await answer(runtime, '跑个慢的');

        expect(lastToolResult(model.requests[1]!).content).toMatch(
            /^start\n\[超过 1 秒，已结束；退出码 无，用时 1\.\d 秒\]$/,
        );
    });

    it('does not leave a file behind when write targets a directory that cannot be created', async () => {
        const model = new ScriptedModel().respond(
            reply(toolCall('write', { file: 'blocker/inner.txt', content: 'x' })),
            say('写不了'),
        );
        const { runtime, workspace } = createRuntime(model);
        writeFileSync(join(workspace, 'blocker'), 'a file, not a directory');

        await answer(runtime, '写文件');

        expect(contentText(lastToolResult(model.requests[1]!).content)).toMatch(
            /^工具 write 执行失败：/,
        );
        expect(existsSync(join(workspace, 'blocker', 'inner.txt'))).toBe(false);
    });
});
