import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SqliteCoreStore, type SqliteCoreStoreOptions } from '../../src/host/sqlite-store.js';
import { createTemporaryDirectory } from '../support/temporary-directory.js';

function openStore(options: SqliteCoreStoreOptions = {}) {
    const path = join(createTemporaryDirectory('core-store-'), 'core.db');
    return { path, store: new SqliteCoreStore(path, options) };
}

/** 用另一个只读连接数事件表，看到的只是已经提交到磁盘的数据。 */
function committedEvents(path: string): number {
    const raw = new DatabaseSync(path, { readOnly: true });
    try {
        return Number(
            (raw.prepare('SELECT COUNT(*) AS n FROM core_event').get() as { n: number }).n,
        );
    } finally {
        raw.close();
    }
}

const personMessage = (text: string) =>
    ({ source: 'person', channel: 'web', kind: 'message', text }) as const;

afterEach(() => {
    vi.useRealTimers();
});

describe('sqlite core store', () => {
    it('keeps data and schema version across reopen without rerunning migrations', () => {
        const { path, store } = openStore();
        store.appendEvent({ source: 'person', channel: 'web', kind: 'message', text: '你好' }, 1);
        store.close();

        const reopened = new SqliteCoreStore(path);
        expect(
            reopened
                .listConversation('web', 10)
                .map((item) => item.type === 'event' && item.event.text),
        ).toEqual(['你好']);
        reopened.close();
        const raw = new DatabaseSync(path);
        expect(
            (raw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version,
        ).toBe(5);
        raw.close();
    });

    it('migrates a version 2 database: old messages are read and nothing says owner', () => {
        const { path, store } = openStore();
        const { event } = store.appendEvent(
            { source: 'person', channel: 'web', kind: 'message', text: '旧消息' },
            5,
        );
        const run = store.createRun(
            {
                lane: 'user',
                channel: 'web',
                triggerEventId: event.id,
                model: 'm',
                contextDigest: null,
            },
            6,
        );
        const note = store.writeNote({ scope: 'shared', text: '旧笔记', sourceRunId: null }, 7);
        store.close();
        const raw = new DatabaseSync(path);
        raw.exec(`
            UPDATE core_event SET source = 'owner';
            UPDATE core_note SET scope = 'owner';
            UPDATE core_run
            SET status = 'interrupted',
                ended_at = 8,
                error = '{"code":"owner_interrupt","message":"主人停止了本轮"}';
            DROP TABLE core_run_message;
            DROP TABLE core_run_prompt;
            DROP TABLE core_prompt_blob;
            DROP INDEX core_event_unclaimed;
            ALTER TABLE core_event DROP COLUMN claim_seq;
            ALTER TABLE core_event DROP COLUMN claimed_at;
            ALTER TABLE core_event DROP COLUMN claimed_run_id;
            PRAGMA user_version = 2;
        `);
        raw.close();

        const migrated = new SqliteCoreStore(path);

        expect(migrated.getEvent(event.id)).toMatchObject({
            source: 'person',
            claimedAt: 5,
            claimedRunId: run.id,
        });
        expect(migrated.getRun(run.id)!.error).toEqual({
            code: 'stop_requested',
            message: '对方停止了本轮',
        });
        expect(migrated.searchNotes('旧笔记', 5)).toEqual([{ ...note, scope: 'shared' }]);
        expect(migrated.listUnclaimedMessages()).toEqual([]);
        expect(migrated.listHistory('web', 10)).toHaveLength(1);
    });

    it('claims each received message once and keeps it out of history until claimed', () => {
        const { store } = openStore();
        const receive = (text: string, at: number) =>
            store.appendEvent({ source: 'person', channel: 'web', kind: 'message', text }, at)
                .event;
        const first = receive('第一条', 1);
        const notice = store.appendEvent(
            { source: 'system', channel: 'web', kind: 'notice', text: '提示' },
            2,
        ).event;
        const second = receive('第二条', 3);
        const run = store.createRun(
            {
                lane: 'user',
                channel: 'web',
                triggerEventId: first.id,
                model: 'm',
                contextDigest: null,
            },
            4,
        );

        expect(notice.claimedAt).toBe(2);
        expect(store.listUnclaimedMessages('web').map((event) => event.text)).toEqual([
            '第一条',
            '第二条',
        ]);
        expect(store.claimMessages([first.id], run.id, 5)).toMatchObject([
            { id: first.id, claimedRunId: run.id, claimedAt: 5 },
        ]);
        expect(store.claimMessages([first.id], run.id, 6)).toEqual([]);
        expect(store.listUnclaimedMessages().map((event) => event.id)).toEqual([second.id]);
        // The notice was recorded before the first message was read, so it comes first.
        expect(
            store.listHistory('web', 10).map((item) => item.type === 'event' && item.event.text),
        ).toEqual(['提示', '第一条']);
    });

    it('orders history by when the model read each message', () => {
        const { store } = openStore();
        const first = store.appendEvent(
            { source: 'person', channel: 'web', kind: 'message', text: '第一条' },
            1,
        ).event;
        const second = store.appendEvent(
            { source: 'person', channel: 'web', kind: 'message', text: '第二条' },
            1,
        ).event;
        const run = store.createRun(
            {
                lane: 'user',
                channel: 'web',
                triggerEventId: first.id,
                model: 'm',
                contextDigest: null,
            },
            1,
        );
        store.claimMessages([first.id], run.id, 1);
        store.createOutbound({ runId: run.id, channel: 'web', text: '回复第一条' }, 1);
        store.claimMessages([second.id], run.id, 1);

        const text = (item: ReturnType<typeof store.listHistory>[number]) =>
            item.type === 'event' ? item.event.text : item.outbound.text;
        expect(store.listHistory('web', 10).map(text)).toEqual(['第一条', '回复第一条', '第二条']);
        expect(store.listConversation('web', 10).map(text)).toEqual([
            '第一条',
            '第二条',
            '回复第一条',
        ]);
    });

    it('makes a write readable at once and durable only after a flush', () => {
        const { path, store } = openStore({ commitDelayMs: 60_000 });

        const { event } = store.appendEvent(personMessage('先显示'), 1);

        expect(store.getEvent(event.id)?.text).toBe('先显示');
        expect(committedEvents(path)).toBe(0);
        store.flush();
        expect(committedEvents(path)).toBe(1);
        store.close();
    });

    it('commits a batch on its own after the commit delay', () => {
        vi.useFakeTimers();
        const { path, store } = openStore({ commitDelayMs: 50 });

        store.appendEvent(personMessage('第一条'), 1);
        store.appendEvent(personMessage('第二条'), 2);
        vi.advanceTimersByTime(49);
        expect(committedEvents(path)).toBe(0);
        vi.advanceTimersByTime(1);

        expect(committedEvents(path)).toBe(2);
        store.close();
    });

    it('rolls back a failed transaction without dropping the rest of its batch', () => {
        const { path, store } = openStore({ commitDelayMs: 60_000 });
        store.appendEvent(personMessage('保留'), 1);

        expect(() =>
            store.transaction(() => {
                store.writeNote({ scope: 'shared', text: '撤销', sourceRunId: null }, 2);
                throw new Error('写到一半失败');
            }),
        ).toThrow('写到一半失败');
        store.close();

        const reopened = new SqliteCoreStore(path);
        expect(reopened.listConversation('web', 10)).toHaveLength(1);
        expect(reopened.listRecentNotes(10)).toEqual([]);
        reopened.close();
    });

    it('commits pending writes when closed', () => {
        const { path, store } = openStore({ commitDelayMs: 60_000 });
        store.appendEvent(personMessage('关闭前写入'), 1);

        store.close();

        expect(committedEvents(path)).toBe(1);
    });

    it('refuses a database written by a newer schema', () => {
        const { path, store } = openStore();
        store.close();
        const raw = new DatabaseSync(path);
        raw.exec('PRAGMA user_version = 99');
        raw.close();

        expect(() => new SqliteCoreStore(path)).toThrow(
            'Database schema version 99 is newer than this build supports',
        );
    });

    it('accepts an event once per dedupe key', () => {
        const { store } = openStore();
        const first = store.appendEvent(
            { source: 'person', channel: 'web', kind: 'message', text: 'a', dedupeKey: 'web:1' },
            1,
        );
        const again = store.appendEvent(
            { source: 'person', channel: 'web', kind: 'message', text: 'a', dedupeKey: 'web:1' },
            2,
        );

        expect(first.created).toBe(true);
        expect(again).toEqual({ event: first.event, created: false });
        expect(store.listConversation('web', 10)).toHaveLength(1);
    });

    it('orders a channel conversation by arrival even within the same millisecond', () => {
        const { store } = openStore();
        const { event } = store.appendEvent(
            { source: 'person', channel: 'web', kind: 'message', text: '问' },
            5,
        );
        const run = store.createRun(
            {
                lane: 'user',
                channel: 'web',
                triggerEventId: event.id,
                model: 'm',
                contextDigest: null,
            },
            5,
        );
        store.createOutbound({ runId: run.id, channel: 'web', text: '答' }, 5);
        store.appendEvent({ source: 'person', channel: 'web', kind: 'message', text: '再问' }, 5);
        store.appendEvent(
            { source: 'person', channel: 'other', kind: 'message', text: '别的渠道' },
            5,
        );

        const texts = store
            .listConversation('web', 10)
            .map((item) => (item.type === 'event' ? item.event.text : item.outbound.text));
        expect(texts).toEqual(['问', '答', '再问']);
        expect(store.listConversation('web', 2).map((item) => item.type)).toEqual([
            'outbound',
            'event',
        ]);
    });

    it('finishes a run once and records delivery once', () => {
        const { store } = openStore();
        const { event } = store.appendEvent(
            { source: 'person', channel: 'web', kind: 'message', text: '问' },
            1,
        );
        const run = store.createRun(
            {
                lane: 'user',
                channel: 'web',
                triggerEventId: event.id,
                model: 'm',
                contextDigest: null,
            },
            1,
        );
        const outbound = store.createOutbound({ runId: run.id, channel: 'web', text: '答' }, 2);

        store.finishRun(
            run.id,
            { status: 'failed', error: { code: 'model_failed', message: 'x', status: 502 } },
            3,
        );
        expect(() => store.finishRun(run.id, { status: 'completed' }, 4)).toThrow(
            `Run ${run.id} is not running.`,
        );
        expect(store.getRun(run.id)).toMatchObject({
            status: 'failed',
            endedAt: 3,
            error: { code: 'model_failed', status: 502 },
        });

        expect(store.markOutboundDelivered(outbound.id, 5)).toMatchObject({
            status: 'delivered',
            deliveredAt: 5,
        });
        expect(store.markOutboundDelivered(outbound.id, 9)).toMatchObject({ deliveredAt: 5 });
        expect(store.markOutboundDelivered('missing', 9)).toBeNull();
    });

    it('stores identical prompt sections once and resolves history references', () => {
        const { path, store } = openStore();
        const { event } = store.appendEvent(personMessage('问'), 1);
        const newRun = (at: number) =>
            store.createRun(
                {
                    lane: 'user',
                    channel: 'web',
                    triggerEventId: event.id,
                    model: 'm',
                    contextDigest: null,
                },
                at,
            );
        const first = newRun(2);
        const outbound = store.createOutbound({ runId: first.id, channel: 'web', text: '答' }, 3);
        const second = newRun(4);
        const tools = [{ name: 'send', description: '发送', parameters: { type: 'object' } }];
        const persona = { name: 'identity', text: '很长的人设' };

        store.saveRunPrompt(first.id, {
            sections: [persona, { name: 'clock', text: '10:00' }],
            tools,
            history: [{ type: 'event', id: event.id }],
        });
        store.saveRunPrompt(second.id, {
            sections: [persona, { name: 'clock', text: '10:05' }],
            tools,
            history: [
                { type: 'event', id: event.id },
                { type: 'outbound', id: outbound.id },
                { type: 'outbound', id: 'missing' },
            ],
        });
        store.appendRunMessage(second.id, { role: 'assistant', content: null });
        store.appendRunMessage(second.id, { role: 'tool', toolCallId: 'c1', content: '已发送。' });
        store.close();

        const raw = new DatabaseSync(path, { readOnly: true });
        const blobs = raw.prepare('SELECT COUNT(*) AS n FROM core_prompt_blob').get() as {
            n: number;
        };
        raw.close();
        expect(blobs.n).toBe(4);
        const reopened = new SqliteCoreStore(path);
        const prompt = reopened.getRunPrompt(second.id)!;
        expect(prompt.sections).toEqual([persona, { name: 'clock', text: '10:05' }]);
        expect(prompt.tools).toEqual(tools);
        expect(prompt.history.map((item) => item.type)).toEqual(['event', 'outbound']);
        expect(prompt.messages).toEqual([
            { role: 'assistant', content: null },
            { role: 'tool', toolCallId: 'c1', content: '已发送。' },
        ]);
        expect(reopened.getRunPrompt(first.id)!.messages).toEqual([]);
        expect(reopened.getRunPrompt('missing')).toBeNull();
        reopened.close();
    });

    it('pages runs newest first', () => {
        const { store } = openStore();
        const { event } = store.appendEvent(
            { source: 'person', channel: 'web', kind: 'message', text: '问' },
            1,
        );
        const ids = [1, 2, 3].map(
            (at) =>
                store.createRun(
                    {
                        lane: 'user',
                        channel: 'web',
                        triggerEventId: event.id,
                        model: 'm',
                        contextDigest: null,
                    },
                    at,
                ).id,
        );

        expect(store.listRuns(2).map((run) => run.id)).toEqual([ids[2], ids[1]]);
        expect(store.listRuns(2, ids[1]).map((run) => run.id)).toEqual([ids[0]]);
    });

    it('matches note keywords literally, including LIKE wildcards', () => {
        const { store } = openStore();
        store.writeNote({ scope: 'shared', text: '报告完成 100%', sourceRunId: null }, 1);
        store.writeNote({ scope: 'shared', text: '报告完成 1000', sourceRunId: null }, 2);

        expect(store.searchNotes('100%', 10).map((note) => note.text)).toEqual(['报告完成 100%']);
        expect(store.searchNotes('报告', 10).map((note) => note.text)).toEqual([
            '报告完成 1000',
            '报告完成 100%',
        ]);
    });

    it('accumulates daily usage per date', () => {
        const { store } = openStore();
        store.addDailyUsage('2026-10-21', 100, 10);
        store.addDailyUsage('2026-10-21', 50, 5);
        store.addDailyUsage('2026-10-22', 1, 1);

        expect(store.getDailyUsage('2026-10-21')).toEqual({ tokensIn: 150, tokensOut: 15 });
        expect(store.getDailyUsage('2026-10-20')).toEqual({ tokensIn: 0, tokensOut: 0 });
    });
});
