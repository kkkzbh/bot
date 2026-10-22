/**
 * 基于 Node 内置 `node:sqlite` 的 `CoreStore` 实现。
 *
 * 数据库使用 WAL 模式并开启外键；表结构通过 `user_version` 记录的版本号逐步迁移。
 *
 * 写入采用批量提交：第一次写入时开启一个事务，之后的写入都进入这个事务，最迟
 * `commitDelayMs` 毫秒后一次提交，或者在 `flush()` 时立即提交。同一个连接能读到尚未提交的
 * 写入，所以界面读到的总是最新状态；磁盘上的状态最多落后一批。`synchronous = NORMAL`
 * 下提交不等待磁盘同步，进程崩溃不丢已提交的数据，整机断电可能丢最后几批。
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type SQLInputValue, type StatementResultingChanges } from 'node:sqlite';
import type {
    ConversationItem,
    CoreEventRecord,
    CoreStore,
    DailyUsage,
    NewEvent,
    HistoryRef,
    NewRun,
    NewRunPrompt,
    NewRunStep,
    NoteRecord,
    OutboundRecord,
    PromptSection,
    RunError,
    RunFinish,
    RunPrompt,
    RunRecord,
    RunStepDetail,
    RunStepRecord,
} from '../core/store/types.js';
import type { ModelMessage, ModelToolSpec } from '../core/model.js';

/** 查询返回的一行，键是列名。 */
type Row = Record<string, SQLInputValue>;

/**
 * 按顺序排列的表结构迁移。每条只执行一次，已执行到第几条记录在 `PRAGMA user_version` 里。
 * 只能在末尾追加，不能修改已有的迁移。
 *
 * - 第 1 条：建立全部基础表。`core_counter` 提供事件和发送记录共用的到达序号。
 * - 第 2 条：运行步骤增加 `detail` 列，保存步骤详情。
 * - 第 3 条：事件增加 `claimed_run_id`、`claimed_at`、`claim_seq`，记录收到的消息被哪次运行、
 *   在什么时候、以什么先后被读取。`claim_seq` 和到达序号共用同一个计数器，用来排出模型
 *   看到的顺序。已有的事件都视为已读，读取先后等于到达先后；收到的消息（当时来源记为
 *   `owner`）能找到由它触发的运行时，补上运行编号。
 * - 第 4 条：保存每次运行加载的上下文。`core_prompt_blob` 按内容的 SHA-256 保存系统提示词
 *   分段和工具说明，相同内容只存一份；`core_run_prompt` 记录运行引用了哪些分段、哪份工具
 *   说明和哪些对话历史；`core_run_message` 保存运行中追加的消息。
 * - 第 5 条：不再有“主人”。事件来源 `owner` 改为 `person`，笔记范围 `owner` 改为 `shared`，
 *   停止原因 `owner_interrupt` 改为 `stop_requested`，已保存上下文中的 `owner` 分段改名为
 *   `person`（分段原文保持当时的内容）。
 */
const MIGRATIONS: readonly string[] = [
    `
    CREATE TABLE core_counter (
        name TEXT PRIMARY KEY,
        value INTEGER NOT NULL
    );
    INSERT INTO core_counter (name, value) VALUES ('feed', 0);

    CREATE TABLE core_event (
        id TEXT PRIMARY KEY,
        feed_seq INTEGER NOT NULL UNIQUE,
        ts INTEGER NOT NULL,
        source TEXT NOT NULL,
        channel TEXT NOT NULL,
        kind TEXT NOT NULL,
        text TEXT NOT NULL,
        dedupe_key TEXT UNIQUE
    );
    CREATE INDEX core_event_channel_feed ON core_event (channel, feed_seq);

    CREATE TABLE core_run (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        lane TEXT NOT NULL,
        channel TEXT NOT NULL,
        trigger_event_id TEXT NOT NULL REFERENCES core_event (id),
        status TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        ended_at INTEGER,
        model TEXT NOT NULL,
        tokens_in INTEGER NOT NULL DEFAULT 0,
        tokens_out INTEGER NOT NULL DEFAULT 0,
        final_text TEXT,
        context_digest TEXT,
        error TEXT
    );
    CREATE INDEX core_run_status ON core_run (status);

    CREATE TABLE core_run_step (
        run_id TEXT NOT NULL REFERENCES core_run (id),
        seq INTEGER NOT NULL,
        kind TEXT NOT NULL,
        name TEXT,
        started_at INTEGER NOT NULL,
        duration_ms INTEGER NOT NULL,
        tokens_in INTEGER NOT NULL,
        tokens_out INTEGER NOT NULL,
        summary TEXT NOT NULL,
        error TEXT,
        PRIMARY KEY (run_id, seq)
    );

    CREATE TABLE core_outbound (
        id TEXT PRIMARY KEY,
        feed_seq INTEGER NOT NULL UNIQUE,
        run_id TEXT NOT NULL REFERENCES core_run (id),
        channel TEXT NOT NULL,
        text TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        delivered_at INTEGER
    );
    CREATE INDEX core_outbound_channel_feed ON core_outbound (channel, feed_seq);
    CREATE INDEX core_outbound_run ON core_outbound (run_id);

    CREATE TABLE core_note (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        text TEXT NOT NULL,
        source_run_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE INDEX core_note_updated ON core_note (updated_at);

    CREATE TABLE core_usage_daily (
        date TEXT PRIMARY KEY,
        tokens_in INTEGER NOT NULL,
        tokens_out INTEGER NOT NULL
    );
    `,
    `
    ALTER TABLE core_run_step ADD COLUMN detail TEXT;
    `,
    `
    ALTER TABLE core_event ADD COLUMN claimed_run_id TEXT REFERENCES core_run (id);
    ALTER TABLE core_event ADD COLUMN claimed_at INTEGER;
    ALTER TABLE core_event ADD COLUMN claim_seq INTEGER;
    UPDATE core_event SET claimed_at = ts, claim_seq = feed_seq;
    UPDATE core_event
    SET claimed_run_id = (
        SELECT id FROM core_run
        WHERE core_run.trigger_event_id = core_event.id
        ORDER BY seq
        LIMIT 1
    )
    WHERE source = 'owner' AND kind = 'message';
    CREATE INDEX core_event_unclaimed ON core_event (feed_seq) WHERE claimed_at IS NULL;
    `,
    `
    CREATE TABLE core_prompt_blob (
        hash TEXT PRIMARY KEY,
        text TEXT NOT NULL
    );

    CREATE TABLE core_run_prompt (
        run_id TEXT PRIMARY KEY REFERENCES core_run (id),
        sections TEXT NOT NULL,
        tools_hash TEXT NOT NULL REFERENCES core_prompt_blob (hash),
        history TEXT NOT NULL
    );

    CREATE TABLE core_run_message (
        run_id TEXT NOT NULL REFERENCES core_run (id),
        seq INTEGER NOT NULL,
        message TEXT NOT NULL,
        PRIMARY KEY (run_id, seq)
    );
    `,
    `
    UPDATE core_event SET source = 'person' WHERE source = 'owner';
    UPDATE core_note SET scope = 'shared' WHERE scope = 'owner';
    UPDATE core_run
    SET error = json_set(error, '$.code', 'stop_requested', '$.message', '对方停止了本轮')
    WHERE json_extract(error, '$.code') = 'owner_interrupt';
    UPDATE core_run_prompt
    SET sections = replace(sections, '"name":"owner"', '"name":"person"');
    `,
];

/** 批量提交的默认最长等待时间（毫秒）。 */
const DEFAULT_COMMIT_DELAY_MS = 50;

/** SQLite 存储的配置。 */
export interface SqliteCoreStoreOptions {
    /** 一批写入最长等待多久提交（毫秒），默认 50。 */
    readonly commitDelayMs?: number;
    /** 后台定时提交失败时调用；这一批写入已经撤销。省略时忽略。 */
    readonly onCommitError?: (error: unknown) => void;
}

/** 外循环的 SQLite 存储。所有方法同步执行，单进程独占写入。 */
export class SqliteCoreStore implements CoreStore {
    /** 数据库连接。 */
    private readonly db: DatabaseSync;
    /** 一批写入最长等待多久提交（毫秒）。 */
    private readonly commitDelayMs: number;
    /** 后台定时提交失败时的回调。 */
    private readonly onCommitError: (error: unknown) => void;
    /** 定时提交当前批次的计时器；没有未提交的批次时为 null。 */
    private commitTimer: ReturnType<typeof setTimeout> | null = null;
    /** 保存点编号，保证嵌套的保存点名称不重复。 */
    private savepointSeq = 0;

    /**
     * 打开数据库并执行尚未执行的迁移；目录不存在时自动创建。
     *
     * @param path - 数据库文件路径；传 `:memory:` 使用内存数据库（测试用）。
     * @param options - 批量提交的等待时间和失败回调。
     * @throws 数据库版本比当前代码支持的更新时抛出。
     */
    constructor(path: string, options: SqliteCoreStoreOptions = {}) {
        if (path !== ':memory:') {
            mkdirSync(dirname(path), { recursive: true });
        }
        this.commitDelayMs = options.commitDelayMs ?? DEFAULT_COMMIT_DELAY_MS;
        this.onCommitError = options.onCommitError ?? (() => {});
        this.db = new DatabaseSync(path);
        this.db.exec(`
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA foreign_keys = ON;
            PRAGMA busy_timeout = 5000;
        `);
        this.migrate();
    }

    /** 提交尚未提交的写入并关闭数据库连接。 */
    close(): void {
        this.flush();
        this.db.close();
    }

    /**
     * {@inheritDoc CoreStore.flush}
     *
     * 实现：提交当前批次的事务并取消定时提交；没有未提交的写入时什么也不做。
     */
    flush(): void {
        if (this.commitTimer) {
            clearTimeout(this.commitTimer);
            this.commitTimer = null;
        }
        if (!this.db.isTransaction) {
            return;
        }
        try {
            this.db.exec('COMMIT');
        } catch (error) {
            if (this.db.isTransaction) {
                this.db.exec('ROLLBACK');
            }
            throw error;
        }
    }

    /**
     * {@inheritDoc CoreStore.transaction}
     *
     * 实现：在当前批次里开一个保存点。`fn` 抛错时只撤销保存点之后的写入，同一批次里其他
     * 操作的写入不受影响；成功时随批次一起提交。
     */
    transaction<T>(fn: () => T): T {
        this.beginBatch();
        this.savepointSeq += 1;
        const name = `core_sp_${this.savepointSeq}`;
        this.db.exec(`SAVEPOINT ${name}`);
        try {
            const result = fn();
            this.db.exec(`RELEASE ${name}`);
            return result;
        } catch (error) {
            this.db.exec(`ROLLBACK TO ${name}`);
            this.db.exec(`RELEASE ${name}`);
            throw error;
        }
    }

    /**
     * {@inheritDoc CoreStore.appendEvent}
     *
     * 实现：在同一事务里先按去重键查找，再分配到达序号并写入。收到的消息写入时为未读；其他
     * 事件不需要被运行读取，写入时就记为已读。
     */
    appendEvent(input: NewEvent, at: number): { event: CoreEventRecord; created: boolean } {
        return this.transaction(() => {
            const dedupeKey = input.dedupeKey ?? null;
            if (dedupeKey) {
                const existing = this.get(
                    'SELECT * FROM core_event WHERE dedupe_key = ?',
                    dedupeKey,
                );
                if (existing) {
                    return { event: toEvent(existing), created: false };
                }
            }
            const id = randomUUID();
            const feedSeq = this.nextFeedSeq();
            const personMessage = isPersonMessage(input);
            this.run(
                `
                    INSERT INTO core_event (
                        id, feed_seq, ts, source, channel, kind, text, dedupe_key,
                        claimed_at, claim_seq
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                `,
                id,
                feedSeq,
                at,
                input.source,
                input.channel,
                input.kind,
                input.text,
                dedupeKey,
                personMessage ? null : at,
                personMessage ? null : feedSeq,
            );
            return { event: this.getEvent(id)!, created: true };
        });
    }

    /**
     * {@inheritDoc CoreStore.getEvent}
     */
    getEvent(id: string): CoreEventRecord | null {
        const row = this.get('SELECT * FROM core_event WHERE id = ?', id);
        return row ? toEvent(row) : null;
    }

    /**
     * {@inheritDoc CoreStore.listConversation}
     *
     * 实现：事件和发送记录按共用的到达序号 `feed_seq` 合并排序，同一毫秒内到达的也能保持先后。
     */
    listConversation(channel: string, limit: number): ConversationItem[] {
        const rows = this.all(
            `
                SELECT * FROM (
                    SELECT 'event' AS item_type, id, feed_seq
                    FROM core_event
                    WHERE channel = ?
                    UNION ALL
                    SELECT 'outbound' AS item_type, id, feed_seq
                    FROM core_outbound
                    WHERE channel = ?
                )
                ORDER BY feed_seq DESC
                LIMIT ?
            `,
            channel,
            channel,
            limit,
        );
        return rows.reverse().map((row) => this.toItem(row));
    }

    /**
     * {@inheritDoc CoreStore.listHistory}
     *
     * 实现：事件按 `claim_seq` 排序，发送记录按 `feed_seq` 排序；两者来自同一个计数器，可以
     * 直接比较。未读消息的 `claim_seq` 为空，被排除在外。
     */
    listHistory(channel: string, limit: number): ConversationItem[] {
        const rows = this.all(
            `
                SELECT * FROM (
                    SELECT 'event' AS item_type, id, claim_seq AS order_seq
                    FROM core_event
                    WHERE channel = ? AND claim_seq IS NOT NULL
                    UNION ALL
                    SELECT 'outbound' AS item_type, id, feed_seq AS order_seq
                    FROM core_outbound
                    WHERE channel = ?
                )
                ORDER BY order_seq DESC
                LIMIT ?
            `,
            channel,
            channel,
            limit,
        );
        return rows.reverse().map((row) => this.toItem(row));
    }

    /**
     * {@inheritDoc CoreStore.listUnclaimedMessages}
     */
    listUnclaimedMessages(channel?: string): CoreEventRecord[] {
        const rows = channel
            ? this.all(
                  `
                      SELECT * FROM core_event
                      WHERE claimed_at IS NULL AND channel = ?
                      ORDER BY feed_seq
                  `,
                  channel,
              )
            : this.all('SELECT * FROM core_event WHERE claimed_at IS NULL ORDER BY feed_seq');
        return rows.map(toEvent);
    }

    /**
     * {@inheritDoc CoreStore.claimMessages}
     *
     * 实现：在同一事务里逐条更新仍为未读的消息，再按到达序号读回这次标记的那些。
     */
    claimMessages(ids: readonly string[], runId: string, at: number): CoreEventRecord[] {
        return this.transaction(() => {
            const claimed: string[] = [];
            for (const id of ids) {
                const result = this.run(
                    `
                        UPDATE core_event
                        SET claimed_run_id = ?, claimed_at = ?, claim_seq = ?
                        WHERE id = ? AND claimed_at IS NULL
                    `,
                    runId,
                    at,
                    this.nextFeedSeq(),
                    id,
                );
                if (result.changes > 0) {
                    claimed.push(id);
                }
            }
            if (claimed.length === 0) {
                return [];
            }
            const placeholders = claimed.map(() => '?').join(', ');
            return this.all(
                `SELECT * FROM core_event WHERE id IN (${placeholders}) ORDER BY feed_seq`,
                ...claimed,
            ).map(toEvent);
        });
    }

    /**
     * {@inheritDoc CoreStore.createRun}
     */
    createRun(input: NewRun, at: number): RunRecord {
        const id = randomUUID();
        this.run(
            `
                INSERT INTO core_run (
                    id, lane, channel, trigger_event_id, status, started_at, model, context_digest
                )
                VALUES (?, ?, ?, ?, 'running', ?, ?, ?)
            `,
            id,
            input.lane,
            input.channel,
            input.triggerEventId,
            at,
            input.model,
            input.contextDigest,
        );
        return this.getRun(id)!;
    }

    /**
     * {@inheritDoc CoreStore.finishRun}
     *
     * 实现：只更新状态仍为 `running` 的运行，没有更新到任何行就抛错。
     */
    finishRun(id: string, finish: RunFinish, at: number): RunRecord {
        const result = this.run(
            `
                UPDATE core_run
                SET status = ?, ended_at = ?, final_text = ?, error = ?
                WHERE id = ? AND status = 'running'
            `,
            finish.status,
            at,
            finish.finalText ?? null,
            finish.error ? JSON.stringify(finish.error) : null,
            id,
        );
        if (result.changes === 0) {
            throw new Error(`Run ${id} is not running.`);
        }
        return this.getRun(id)!;
    }

    /**
     * {@inheritDoc CoreStore.addRunUsage}
     */
    addRunUsage(id: string, tokensIn: number, tokensOut: number): void {
        this.run(
            `
                UPDATE core_run
                SET tokens_in = tokens_in + ?, tokens_out = tokens_out + ?
                WHERE id = ?
            `,
            tokensIn,
            tokensOut,
            id,
        );
    }

    /**
     * {@inheritDoc CoreStore.getRun}
     */
    getRun(id: string): RunRecord | null {
        const row = this.get('SELECT * FROM core_run WHERE id = ?', id);
        return row ? toRun(row) : null;
    }

    /**
     * {@inheritDoc CoreStore.listActiveRuns}
     */
    listActiveRuns(): RunRecord[] {
        return this.all("SELECT * FROM core_run WHERE status = 'running' ORDER BY seq").map(toRun);
    }

    /**
     * {@inheritDoc CoreStore.listRuns}
     *
     * 实现：按自增列 `seq` 排序和翻页。
     */
    listRuns(limit: number, before?: string): RunRecord[] {
        if (!before) {
            return this.all('SELECT * FROM core_run ORDER BY seq DESC LIMIT ?', limit).map(toRun);
        }
        const rows = this.all(
            `
                SELECT * FROM core_run
                WHERE seq < (SELECT seq FROM core_run WHERE id = ?)
                ORDER BY seq DESC
                LIMIT ?
            `,
            before,
            limit,
        );
        return rows.map(toRun);
    }

    /**
     * {@inheritDoc CoreStore.appendRunStep}
     *
     * 实现：在同一事务里取当前最大序号加 1。
     */
    appendRunStep(input: NewRunStep): RunStepRecord {
        return this.transaction(() => {
            const next = this.get(
                'SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM core_run_step WHERE run_id = ?',
                input.runId,
            )!;
            const seq = Number(next.seq);
            this.run(
                `
                    INSERT INTO core_run_step (
                        run_id, seq, kind, name, started_at, duration_ms,
                        tokens_in, tokens_out, summary, detail, error
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                `,
                input.runId,
                seq,
                input.kind,
                input.name,
                input.startedAt,
                input.durationMs,
                input.tokensIn,
                input.tokensOut,
                input.summary,
                input.detail ? JSON.stringify(input.detail) : null,
                input.error ? JSON.stringify(input.error) : null,
            );
            return { ...input, seq };
        });
    }

    /**
     * {@inheritDoc CoreStore.listRunSteps}
     */
    listRunSteps(runId: string): RunStepRecord[] {
        const rows = this.all('SELECT * FROM core_run_step WHERE run_id = ? ORDER BY seq', runId);
        return rows.map((row) => ({
            runId: String(row.run_id),
            seq: Number(row.seq),
            kind: String(row.kind) as RunStepRecord['kind'],
            name: nullableString(row.name),
            startedAt: Number(row.started_at),
            durationMs: Number(row.duration_ms),
            tokensIn: Number(row.tokens_in),
            tokensOut: Number(row.tokens_out),
            summary: String(row.summary),
            detail: parseJson<RunStepDetail>(row.detail),
            error: parseJson<RunError>(row.error),
        }));
    }

    /**
     * {@inheritDoc CoreStore.saveRunPrompt}
     *
     * 实现：分段正文和工具说明按内容哈希写入 `core_prompt_blob`，已有的跳过；运行只记哈希
     * 和对话历史引用。
     */
    saveRunPrompt(runId: string, prompt: NewRunPrompt): void {
        this.transaction(() => {
            const sections = prompt.sections.map((section) => ({
                name: section.name,
                hash: this.saveBlob(section.text),
            }));
            this.run(
                `
                    INSERT INTO core_run_prompt (run_id, sections, tools_hash, history)
                    VALUES (?, ?, ?, ?)
                `,
                runId,
                JSON.stringify(sections),
                this.saveBlob(JSON.stringify(prompt.tools)),
                JSON.stringify(prompt.history),
            );
        });
    }

    /**
     * {@inheritDoc CoreStore.appendRunMessage}
     */
    appendRunMessage(runId: string, message: ModelMessage): void {
        this.run(
            `
                INSERT INTO core_run_message (run_id, seq, message)
                VALUES (
                    ?,
                    (SELECT COALESCE(MAX(seq), 0) + 1 FROM core_run_message WHERE run_id = ?),
                    ?
                )
            `,
            runId,
            runId,
            JSON.stringify(message),
        );
    }

    /**
     * {@inheritDoc CoreStore.getRunPrompt}
     *
     * 实现：按哈希取回分段正文和工具说明，按引用取回事件和发送记录。
     */
    getRunPrompt(runId: string): RunPrompt | null {
        const row = this.get('SELECT * FROM core_run_prompt WHERE run_id = ?', runId);
        if (!row) {
            return null;
        }
        const sectionRefs = parseJson<{ name: string; hash: string }[]>(row.sections) ?? [];
        const sections: PromptSection[] = sectionRefs.map((section) => ({
            name: section.name,
            text: this.getBlob(section.hash) ?? '',
        }));
        const historyRefs = parseJson<HistoryRef[]>(row.history) ?? [];
        const history = historyRefs.flatMap((ref): ConversationItem[] => {
            if (ref.type === 'event') {
                const event = this.getEvent(ref.id);
                return event ? [{ type: 'event', ts: event.ts, event }] : [];
            }
            const outbound = this.getOutbound(ref.id);
            return outbound ? [{ type: 'outbound', ts: outbound.createdAt, outbound }] : [];
        });
        const messages = this.all(
            'SELECT message FROM core_run_message WHERE run_id = ? ORDER BY seq',
            runId,
        ).map((message) => parseJson<ModelMessage>(message.message)!);
        return {
            sections,
            tools: parseJson<ModelToolSpec[]>(this.getBlob(String(row.tools_hash))) ?? [],
            history,
            messages,
        };
    }

    /**
     * {@inheritDoc CoreStore.createOutbound}
     *
     * 实现：在同一事务里分配到达序号并写入。
     */
    createOutbound(
        input: { runId: string; channel: string; text: string },
        at: number,
    ): OutboundRecord {
        return this.transaction(() => {
            const id = randomUUID();
            this.run(
                `
                    INSERT INTO core_outbound (
                        id, feed_seq, run_id, channel, text, status, created_at
                    )
                    VALUES (?, ?, ?, ?, ?, 'intent', ?)
                `,
                id,
                this.nextFeedSeq(),
                input.runId,
                input.channel,
                input.text,
                at,
            );
            return this.getOutbound(id)!;
        });
    }

    /**
     * {@inheritDoc CoreStore.markOutboundDelivered}
     *
     * 实现：只更新状态仍为 `intent` 的记录，所以重复确认保留第一次的时间。
     */
    markOutboundDelivered(id: string, at: number): OutboundRecord | null {
        this.run(
            `
                UPDATE core_outbound
                SET status = 'delivered', delivered_at = ?
                WHERE id = ? AND status = 'intent'
            `,
            at,
            id,
        );
        return this.getOutbound(id);
    }

    /**
     * {@inheritDoc CoreStore.writeNote}
     */
    writeNote(
        input: { scope: string; text: string; sourceRunId: string | null },
        at: number,
    ): NoteRecord {
        const id = randomUUID();
        this.run(
            `
                INSERT INTO core_note (
                    id, scope, text, source_run_id, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?)
            `,
            id,
            input.scope,
            input.text,
            input.sourceRunId,
            at,
            at,
        );
        return this.getNote(id)!;
    }

    /**
     * {@inheritDoc CoreStore.searchNotes}
     *
     * 实现：转义 `\`、`%`、`_` 后用 `LIKE ... ESCAPE` 匹配。
     */
    searchNotes(query: string, limit: number): NoteRecord[] {
        const pattern = `%${query.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
        const rows = this.all(
            `
                SELECT * FROM core_note
                WHERE text LIKE ? ESCAPE '\\'
                ORDER BY updated_at DESC
                LIMIT ?
            `,
            pattern,
            limit,
        );
        return rows.map(toNote);
    }

    /**
     * {@inheritDoc CoreStore.listRecentNotes}
     */
    listRecentNotes(limit: number): NoteRecord[] {
        return this.all('SELECT * FROM core_note ORDER BY updated_at DESC LIMIT ?', limit).map(
            toNote,
        );
    }

    /**
     * {@inheritDoc CoreStore.addDailyUsage}
     *
     * 实现：当天没有记录时插入，已有记录时累加。
     */
    addDailyUsage(date: string, tokensIn: number, tokensOut: number): void {
        this.run(
            `
                INSERT INTO core_usage_daily (date, tokens_in, tokens_out)
                VALUES (?, ?, ?)
                ON CONFLICT (date) DO UPDATE SET
                    tokens_in = tokens_in + excluded.tokens_in,
                    tokens_out = tokens_out + excluded.tokens_out
            `,
            date,
            tokensIn,
            tokensOut,
        );
    }

    /**
     * {@inheritDoc CoreStore.getDailyUsage}
     */
    getDailyUsage(date: string): DailyUsage {
        const row = this.get(
            'SELECT tokens_in, tokens_out FROM core_usage_daily WHERE date = ?',
            date,
        );
        return {
            tokensIn: Number(row?.tokens_in ?? 0),
            tokensOut: Number(row?.tokens_out ?? 0),
        };
    }

    /**
     * 分配下一个到达序号。事件和发送记录共用这个序号，对话因此能保持真实的到达顺序。
     *
     * @returns 新的序号，从 1 开始递增。
     */
    private nextFeedSeq(): number {
        const row = this.get(
            "UPDATE core_counter SET value = value + 1 WHERE name = 'feed' RETURNING value",
        )!;
        return Number(row.value);
    }

    /**
     * 按内容保存一段文本，相同内容只存一份。
     *
     * @param text - 文本。
     * @returns 文本的 SHA-256 十六进制哈希。
     */
    private saveBlob(text: string): string {
        const hash = createHash('sha256').update(text).digest('hex');
        this.run('INSERT OR IGNORE INTO core_prompt_blob (hash, text) VALUES (?, ?)', hash, text);
        return hash;
    }

    /**
     * 按哈希读取保存的文本。
     *
     * @param hash - {@link SqliteCoreStore.saveBlob} 返回的哈希。
     * @returns 文本；不存在时为 null。
     */
    private getBlob(hash: string): string | null {
        const row = this.get('SELECT text FROM core_prompt_blob WHERE hash = ?', hash);
        return row ? String(row.text) : null;
    }

    /**
     * 按编号读取发送记录。
     *
     * @param id - 发送记录编号。
     * @returns 发送记录；不存在时为 null。
     */
    private getOutbound(id: string): OutboundRecord | null {
        const row = this.get('SELECT * FROM core_outbound WHERE id = ?', id);
        if (!row) {
            return null;
        }
        return {
            id: String(row.id),
            runId: String(row.run_id),
            channel: String(row.channel),
            text: String(row.text),
            status: String(row.status) as OutboundRecord['status'],
            createdAt: Number(row.created_at),
            deliveredAt: nullableNumber(row.delivered_at),
        };
    }

    /**
     * 把合并查询的一行转成对话项。
     *
     * @param row - 含 `item_type`（`event` 或 `outbound`）和 `id` 的行。
     * @returns 对应的事件或发送记录。
     */
    private toItem(row: Row): ConversationItem {
        if (row.item_type === 'event') {
            const event = this.getEvent(String(row.id))!;
            return { type: 'event', ts: event.ts, event };
        }
        const outbound = this.getOutbound(String(row.id))!;
        return { type: 'outbound', ts: outbound.createdAt, outbound };
    }

    /**
     * 按编号读取笔记。
     *
     * @param id - 笔记编号。
     * @returns 笔记；不存在时为 null。
     */
    private getNote(id: string): NoteRecord | null {
        const row = this.get('SELECT * FROM core_note WHERE id = ?', id);
        return row ? toNote(row) : null;
    }

    /**
     * 执行查询并取第一行。
     *
     * @param sql - SQL 语句，参数用 `?` 占位。
     * @param params - 按顺序绑定的参数。
     * @returns 第一行；没有结果时为 undefined。
     */
    private get(sql: string, ...params: SQLInputValue[]): Row | undefined {
        return this.db.prepare(sql).get(...params) as Row | undefined;
    }

    /**
     * 执行查询并取全部行。
     *
     * @param sql - SQL 语句，参数用 `?` 占位。
     * @param params - 按顺序绑定的参数。
     * @returns 全部结果行。
     */
    private all(sql: string, ...params: SQLInputValue[]): Row[] {
        return this.db.prepare(sql).all(...params) as Row[];
    }

    /**
     * 在当前批次里执行写入语句；没有批次时先开启一个。
     *
     * @param sql - SQL 语句，参数用 `?` 占位。
     * @param params - 按顺序绑定的参数。
     * @returns 受影响的行数和最后插入的行号。
     */
    private run(sql: string, ...params: SQLInputValue[]): StatementResultingChanges {
        this.beginBatch();
        return this.db.prepare(sql).run(...params);
    }

    /** 没有未提交的批次时开启一个，并安排在 `commitDelayMs` 毫秒后提交。 */
    private beginBatch(): void {
        if (this.db.isTransaction) {
            return;
        }
        this.db.exec('BEGIN IMMEDIATE');
        this.commitTimer = setTimeout(() => this.commitInBackground(), this.commitDelayMs);
        this.commitTimer.unref?.();
    }

    /** 定时提交当前批次；失败时交给 `onCommitError`。 */
    private commitInBackground(): void {
        this.commitTimer = null;
        try {
            this.flush();
        } catch (error) {
            this.onCommitError(error);
        }
    }

    /**
     * 执行尚未执行的迁移，每条迁移在独立事务里立即提交并更新 `user_version`，不走批量提交。
     *
     * @throws 数据库版本比当前代码支持的更新时抛出，避免旧代码误改新结构。
     */
    private migrate(): void {
        const current = Number(this.get('PRAGMA user_version')!.user_version);
        if (current > MIGRATIONS.length) {
            const reason = `Database schema version ${current} is newer than this build supports`;
            throw new Error(`${reason} (${MIGRATIONS.length}).`);
        }
        for (let version = current; version < MIGRATIONS.length; version += 1) {
            this.db.exec('BEGIN IMMEDIATE');
            try {
                this.db.exec(MIGRATIONS[version]!);
                this.db.exec(`PRAGMA user_version = ${version + 1}`);
                this.db.exec('COMMIT');
            } catch (error) {
                this.db.exec('ROLLBACK');
                throw error;
            }
        }
    }
}

/**
 * 把 `core_event` 的一行转成事件记录。
 *
 * @param row - 查询结果行。
 * @returns 事件记录。
 */
function toEvent(row: Row): CoreEventRecord {
    return {
        id: String(row.id),
        ts: Number(row.ts),
        source: String(row.source) as CoreEventRecord['source'],
        channel: String(row.channel),
        kind: String(row.kind) as CoreEventRecord['kind'],
        text: String(row.text),
        dedupeKey: nullableString(row.dedupe_key),
        claimedRunId: nullableString(row.claimed_run_id),
        claimedAt: nullableNumber(row.claimed_at),
    };
}

/**
 * 判断一条事件是不是需要被运行读取的、某个人发来的消息。
 *
 * @param event - 事件的来源和种类。
 * @returns 来源为 `person` 且种类为 `message` 时为 true。
 */
function isPersonMessage(event: Pick<NewEvent, 'source' | 'kind'>): boolean {
    return event.source === 'person' && event.kind === 'message';
}

/**
 * 把 `core_run` 的一行转成运行记录。
 *
 * @param row - 查询结果行。
 * @returns 运行记录。
 */
function toRun(row: Row): RunRecord {
    return {
        id: String(row.id),
        lane: String(row.lane) as RunRecord['lane'],
        channel: String(row.channel),
        triggerEventId: String(row.trigger_event_id),
        status: String(row.status) as RunRecord['status'],
        startedAt: Number(row.started_at),
        endedAt: nullableNumber(row.ended_at),
        model: String(row.model),
        tokensIn: Number(row.tokens_in),
        tokensOut: Number(row.tokens_out),
        finalText: nullableString(row.final_text),
        contextDigest: nullableString(row.context_digest),
        error: parseJson<RunError>(row.error),
    };
}

/**
 * 把 `core_note` 的一行转成笔记记录。
 *
 * @param row - 查询结果行。
 * @returns 笔记记录。
 */
function toNote(row: Row): NoteRecord {
    return {
        id: String(row.id),
        scope: String(row.scope),
        text: String(row.text),
        sourceRunId: nullableString(row.source_run_id),
        createdAt: Number(row.created_at),
        updatedAt: Number(row.updated_at),
    };
}

/**
 * 读取可空的文本列。
 *
 * @param value - 列值。
 * @returns 列值为 NULL 或不存在时为 null，否则转成字符串。
 */
function nullableString(value: SQLInputValue | undefined): string | null {
    return value === null || value === undefined ? null : String(value);
}

/**
 * 读取可空的数值列。
 *
 * @param value - 列值。
 * @returns 列值为 NULL 或不存在时为 null，否则转成数字。
 */
function nullableNumber(value: SQLInputValue | undefined): number | null {
    return value === null || value === undefined ? null : Number(value);
}

/**
 * 读取保存为 JSON 文本的列。
 *
 * @typeParam T - 列中保存的数据类型。
 * @param value - 列值。
 * @returns 解析后的值；列值不是字符串（例如 NULL）时为 null。
 */
function parseJson<T>(value: SQLInputValue | undefined): T | null {
    return typeof value === 'string' ? (JSON.parse(value) as T) : null;
}
