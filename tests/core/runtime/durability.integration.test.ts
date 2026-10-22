import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import type { OutboundRecord } from '../../../src/core/store/types.js';
import { SqliteCoreStore } from '../../../src/host/sqlite-store.js';
import { createTemporaryDirectory } from '../../support/temporary-directory.js';
import {
    RecordingChannel,
    ScriptedModel,
    createRuntime,
    held,
    personSays,
    say,
} from '../fixtures.js';

/**
 * 用另一个只读连接数表里的行，看到的只是已经提交到磁盘的数据。
 *
 * @param path - 数据库文件。
 * @param table - 表名。
 * @returns 已提交的行数。
 */
function committedRows(path: string, table: 'core_event' | 'core_outbound'): number {
    const raw = new DatabaseSync(path, { readOnly: true });
    try {
        return Number((raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
    } finally {
        raw.close();
    }
}

/**
 * 在临时目录里打开一个不会自动提交的存储，只有显式落盘才会写到磁盘。
 *
 * @returns 数据库路径和存储。
 */
function openStore() {
    const path = join(createTemporaryDirectory('core-runtime-'), 'core.db');
    return { path, store: new SqliteCoreStore(path, { commitDelayMs: 60_000 }) };
}

describe('runtime durability', () => {
    it('has a received message on disk once it is accepted', async () => {
        const { path, store } = openStore();
        const { runtime } = createRuntime(new ScriptedModel().respond(say('收到')), { store });

        personSays(runtime, '记一下');

        expect(committedRows(path, 'core_event')).toBe(1);
        await runtime.idle();
        store.close();
    });

    it('puts a message on disk before handing it to the channel', async () => {
        const { path, store } = openStore();
        const committedAtDelivery: number[] = [];
        const channel = new (class extends RecordingChannel {
            override async deliver(outbound: OutboundRecord): Promise<void> {
                committedAtDelivery.push(committedRows(path, 'core_outbound'));
                await super.deliver(outbound);
            }
        })();
        const { runtime } = createRuntime(new ScriptedModel().respond(say('你好呀')), {
            store,
            channels: { web: channel },
        });

        personSays(runtime, '你好');
        await runtime.idle();

        expect(committedAtDelivery).toEqual([1]);
        store.close();
    });

    it('marks runs left running by a crash as interrupted and reads unread messages on start', async () => {
        const { path, store } = openStore();
        const stuck = held(say('不会发出'));
        const first = createRuntime(new ScriptedModel().respond(stuck.responder), { store });
        personSays(first.runtime, '写到一半');
        await vi.waitFor(() => expect(store.listActiveRuns()).toHaveLength(1));
        personSays(first.runtime, '重启前没读到');
        store.close();

        const reopened = new SqliteCoreStore(path, { commitDelayMs: 60_000 });
        const model = new ScriptedModel().respond(say('读到了'));
        const { runtime, channel } = createRuntime(model, { store: reopened });
        runtime.recover();
        await runtime.idle();

        expect(reopened.listRuns(10)).toMatchObject([
            { status: 'completed' },
            { status: 'interrupted', error: { code: 'restart' } },
        ]);
        expect(
            reopened
                .listConversation('web', 10)
                .some(
                    (item) =>
                        item.type === 'event' && item.event.text === '服务重启，上一轮没有完成',
                ),
        ).toBe(true);
        expect(channel.delivered.map((outbound) => outbound.text)).toEqual(['读到了']);
        reopened.close();
    });
});
