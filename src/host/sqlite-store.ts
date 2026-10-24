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
    FileRecord,
    NewEvent,
    NewFile,
    NewRun,
    NewRunPrompt,
    NewRunStep,
    NewTaskItem,
    NoteRecord,
    OutboundDraft,
    OutboundRecord,
    TaskDeliverable,
    TaskItemRecord,
    TaskRecord,
    TaskReport,
    TaskTurnFinish,
    TaskTurnRecord,
    TaskTurnRef,
    TaskRunnerConfig,
    PromptSection,
    RunError,
    RunFinish,
    RunPrompt,
    SegmentReason,
    TranscriptEntry,
    TranscriptSegment,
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
 * - 第 1 条：建立全部表。2026-10-22 上下文组装改为只追加的对话记录时，之前只有本机测试
 *   数据，所以把此前的六条迁移合并成这一条，旧数据直接清空，不做迁移。
 *   - `core_counter`：事件和发送记录共用的到达序号。
 *   - `core_event`：收到的消息和系统事件；`claimed_run_id`、`claimed_at` 记录消息被哪次
 *     运行、在什么时候读取，未读时为空。
 *   - `core_run`、`core_run_step`：运行和它的步骤，`detail` 保存步骤详情。
 *   - `core_outbound`：智能体发出的消息。
 *   - `core_note`、`core_usage_daily`：笔记和每日用量。
 *   - `core_prompt_blob`：按内容的 SHA-256 保存系统提示词分段和工具说明，相同内容只存一份。
 *   - `core_transcript_segment`、`core_transcript`：每段对话只追加的对话记录，按段落保存
 *     交给模型的每条消息，压缩时开始新段落。
 *   - `core_run_prompt`：每次运行引用的分段、工具说明和段落。
 * - 第 2 条（2026-10-23）：多类消息和任务委派。
 *   - `core_file`：文件库的元数据，内容由 `FileLibrary` 按哈希存在磁盘上。
 *   - `core_event.attachments`：消息附件的文件编号（JSON 数组）。
 *   - `core_outbound.kind`、`title`、`file_id`：发出的消息的种类、HTML 卡片标题和文件。
 *   - `core_task`、`core_task_turn`、`core_task_item`：派出去的任务、每一轮和过程中的进展。
 * - 第 3 条（2026-10-23）：把派出任务和任务完成后被唤醒的运行归到同一个活动。
 *   - `core_run.activity_id`：所属活动；为空时就是运行自己的编号。
 *   - `core_task_turn.run_id`：发起这一轮的运行。
 *   - `core_event.task_id`、`task_turn`：任务通知对应的任务和轮次。
 *   - 已有数据按任务的创建者补上第一轮的发起者，按通知开头的“任务 t_xxx「…」第 N 轮”补上
 *     通知的任务和轮次，再把只由通知触发的运行归到发起那一轮的活动。
 * - 第 4 条（2026-10-24）：`core_task_turn.config`，执行者这一轮用的模型、思考程度和沙箱（JSON）。
 *   之前的轮次没有记录，保持为空。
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
        dedupe_key TEXT UNIQUE,
        claimed_run_id TEXT REFERENCES core_run (id),
        claimed_at INTEGER
    );
    CREATE INDEX core_event_channel_feed ON core_event (channel, feed_seq);
    CREATE INDEX core_event_unclaimed ON core_event (feed_seq) WHERE claimed_at IS NULL;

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
        detail TEXT,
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

    CREATE TABLE core_prompt_blob (
        hash TEXT PRIMARY KEY,
        text TEXT NOT NULL
    );

    CREATE TABLE core_transcript_segment (
        id TEXT PRIMARY KEY,
        conversation TEXT NOT NULL,
        seq INTEGER NOT NULL,
        reason TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        UNIQUE (conversation, seq)
    );

    CREATE TABLE core_transcript (
        segment_id TEXT NOT NULL REFERENCES core_transcript_segment (id),
        seq INTEGER NOT NULL,
        run_id TEXT REFERENCES core_run (id),
        created_at INTEGER NOT NULL,
        message TEXT NOT NULL,
        PRIMARY KEY (segment_id, seq)
    );

    CREATE TABLE core_run_prompt (
        run_id TEXT PRIMARY KEY REFERENCES core_run (id),
        sections TEXT NOT NULL,
        tools_hash TEXT NOT NULL REFERENCES core_prompt_blob (hash),
        segment_id TEXT NOT NULL REFERENCES core_transcript_segment (id)
    );
    `,
    `
    CREATE TABLE core_file (
        id TEXT PRIMARY KEY,
        sha256 TEXT NOT NULL,
        name TEXT NOT NULL,
        mime TEXT NOT NULL,
        size INTEGER NOT NULL,
        source TEXT NOT NULL,
        created_at INTEGER NOT NULL
    );
    CREATE INDEX core_file_sha256 ON core_file (sha256);

    ALTER TABLE core_event ADD COLUMN attachments TEXT NOT NULL DEFAULT '[]';

    ALTER TABLE core_outbound ADD COLUMN kind TEXT NOT NULL DEFAULT 'text';
    ALTER TABLE core_outbound ADD COLUMN title TEXT;
    ALTER TABLE core_outbound ADD COLUMN file_id TEXT REFERENCES core_file (id);

    CREATE TABLE core_task (
        id TEXT PRIMARY KEY,
        channel TEXT NOT NULL,
        title TEXT NOT NULL,
        brief TEXT NOT NULL,
        runner TEXT NOT NULL,
        thread_id TEXT,
        status TEXT NOT NULL,
        dir TEXT NOT NULL,
        created_by_run_id TEXT NOT NULL REFERENCES core_run (id),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE INDEX core_task_updated ON core_task (updated_at);

    CREATE TABLE core_task_turn (
        task_id TEXT NOT NULL REFERENCES core_task (id),
        seq INTEGER NOT NULL,
        input TEXT NOT NULL,
        status TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        ended_at INTEGER,
        final_text TEXT,
        report TEXT,
        deliverables TEXT NOT NULL DEFAULT '[]',
        error TEXT,
        tokens_in INTEGER NOT NULL DEFAULT 0,
        tokens_out INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (task_id, seq)
    );

    CREATE TABLE core_task_item (
        task_id TEXT NOT NULL REFERENCES core_task (id),
        seq INTEGER NOT NULL,
        turn_seq INTEGER NOT NULL,
        at INTEGER NOT NULL,
        kind TEXT NOT NULL,
        text TEXT NOT NULL,
        PRIMARY KEY (task_id, seq)
    );
    `,
    `
    ALTER TABLE core_run ADD COLUMN activity_id TEXT;
    CREATE INDEX core_run_activity ON core_run (activity_id, seq);

    ALTER TABLE core_task_turn ADD COLUMN run_id TEXT REFERENCES core_run (id);
    CREATE INDEX core_task_turn_run ON core_task_turn (run_id);
    UPDATE core_task_turn
    SET run_id = (SELECT created_by_run_id FROM core_task WHERE core_task.id = core_task_turn.task_id)
    WHERE seq = 1;

    ALTER TABLE core_event ADD COLUMN task_id TEXT;
    ALTER TABLE core_event ADD COLUMN task_turn INTEGER;
    CREATE INDEX core_event_task ON core_event (task_id, task_turn) WHERE task_id IS NOT NULL;
    UPDATE core_event
    SET task_id = substr(text, 4, 8),
        task_turn = CAST(substr(text, instr(text, '」第 ') + 3) AS INTEGER)
    WHERE source = 'task' AND substr(text, 1, 5) = '任务 t_' AND instr(text, '」第 ') > 0;

    UPDATE core_run
    SET activity_id = (
        SELECT starter.id
        FROM core_event e
        JOIN core_task_turn t ON t.task_id = e.task_id AND t.seq = e.task_turn
        JOIN core_run starter ON starter.id = t.run_id
        WHERE e.id = core_run.trigger_event_id
    )
    WHERE trigger_event_id IN (SELECT id FROM core_event WHERE task_id IS NOT NULL);
    `,
    `
    ALTER TABLE core_task_turn ADD COLUMN config TEXT;
    `,
];

/** 读取任务时的列：任务本身，加上最近一轮的执行者配置。 */
const TASK_COLUMNS = `
    core_task.*,
    (
        SELECT t.config FROM core_task_turn t
        WHERE t.task_id = core_task.id
        ORDER BY t.seq DESC
        LIMIT 1
    ) AS config
`;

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
     * 实现：在同一事务里先按去重键查找，再分配到达序号并写入。收到的消息和任务通知写入时
     * 为未读；其他事件不需要被运行读取，写入时就记为已读。
     *
     * @throws 附件的文件编号不在文件库里时抛出。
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
                    return { event: this.eventFrom(existing), created: false };
                }
            }
            const attachments = input.attachments ?? [];
            for (const fileId of attachments) {
                if (!this.getFile(fileId)) {
                    throw new Error(`File ${fileId} is not in the library.`);
                }
            }
            const id = randomUUID();
            const feedSeq = this.nextFeedSeq();
            this.run(
                `
                    INSERT INTO core_event (
                        id, feed_seq, ts, source, channel, kind, text, attachments, dedupe_key,
                        claimed_at, task_id, task_turn
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                `,
                id,
                feedSeq,
                at,
                input.source,
                input.channel,
                input.kind,
                input.text,
                JSON.stringify(attachments),
                dedupeKey,
                needsClaim(input) ? null : at,
                input.task?.taskId ?? null,
                input.task?.turn ?? null,
            );
            return { event: this.getEvent(id)!, created: true };
        });
    }

    /**
     * {@inheritDoc CoreStore.getEvent}
     */
    getEvent(id: string): CoreEventRecord | null {
        const row = this.get('SELECT * FROM core_event WHERE id = ?', id);
        return row ? this.eventFrom(row) : null;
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
        return rows.map((row) => this.eventFrom(row));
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
                        SET claimed_run_id = ?, claimed_at = ?
                        WHERE id = ? AND claimed_at IS NULL
                    `,
                    runId,
                    at,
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
            ).map((row) => this.eventFrom(row));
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
                    id, activity_id, lane, channel, trigger_event_id, status, started_at, model,
                    context_digest
                )
                VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?)
            `,
            id,
            input.activityId ?? id,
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
     * {@inheritDoc CoreStore.listActivities}
     *
     * 实现：活动的第一次运行满足 `activity_id = id`（迁移前的运行 `activity_id` 为空）；
     * 按活动里最后一次运行的自增列 `seq` 排序和翻页。
     */
    listActivities(limit: number, before?: string): RunRecord[] {
        const latest = `
            SELECT COALESCE(activity_id, id) AS activity, MAX(seq) AS last_seq
            FROM core_run
            GROUP BY COALESCE(activity_id, id)
        `;
        const rows = before
            ? this.all(
                  `
                      WITH latest AS (${latest})
                      SELECT core_run.* FROM latest
                      JOIN core_run ON core_run.id = latest.activity
                      WHERE latest.last_seq < (SELECT last_seq FROM latest WHERE activity = ?)
                      ORDER BY latest.last_seq DESC
                      LIMIT ?
                  `,
                  before,
                  limit,
              )
            : this.all(
                  `
                      WITH latest AS (${latest})
                      SELECT core_run.* FROM latest
                      JOIN core_run ON core_run.id = latest.activity
                      ORDER BY latest.last_seq DESC
                      LIMIT ?
                  `,
                  limit,
              );
        return rows.map(toRun);
    }

    /**
     * {@inheritDoc CoreStore.listActivityRuns}
     */
    listActivityRuns(activityId: string): RunRecord[] {
        return this.all(
            'SELECT * FROM core_run WHERE COALESCE(activity_id, id) = ? ORDER BY seq',
            activityId,
        ).map(toRun);
    }

    /**
     * {@inheritDoc CoreStore.listActivityTaskTurns}
     */
    listActivityTaskTurns(activityId: string): TaskTurnRecord[] {
        const rows = this.all(
            `
                SELECT t.* FROM core_task_turn t
                WHERE t.run_id IN (
                    SELECT id FROM core_run WHERE COALESCE(activity_id, id) = ?
                )
                OR EXISTS (
                    SELECT 1 FROM core_event e
                    JOIN core_run r ON r.id = e.claimed_run_id
                    WHERE e.task_id = t.task_id
                        AND e.task_turn = t.seq
                        AND COALESCE(r.activity_id, r.id) = ?
                )
                ORDER BY t.started_at, t.task_id, t.seq
            `,
            activityId,
            activityId,
        );
        return rows.map(toTaskTurn);
    }

    /**
     * {@inheritDoc CoreStore.findTaskNotice}
     */
    findTaskNotice(ref: TaskTurnRef): CoreEventRecord | null {
        const row = this.get(
            `
                SELECT * FROM core_event
                WHERE task_id = ? AND task_turn = ?
                ORDER BY feed_seq
                LIMIT 1
            `,
            ref.taskId,
            ref.turn,
        );
        return row ? this.eventFrom(row) : null;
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
     * 和段落编号。
     */
    saveRunPrompt(runId: string, prompt: NewRunPrompt): void {
        this.transaction(() => {
            const sections = prompt.sections.map((section) => ({
                name: section.name,
                hash: this.saveBlob(section.text),
            }));
            this.run(
                `
                    INSERT INTO core_run_prompt (run_id, sections, tools_hash, segment_id)
                    VALUES (?, ?, ?, ?)
                `,
                runId,
                JSON.stringify(sections),
                this.saveBlob(JSON.stringify(prompt.tools)),
                prompt.segmentId,
            );
        });
    }

    /**
     * {@inheritDoc CoreStore.getRunPrompt}
     *
     * 实现：按哈希取回分段正文和工具说明。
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
        return {
            sections,
            tools: parseJson<ModelToolSpec[]>(this.getBlob(String(row.tools_hash))) ?? [],
            segmentId: String(row.segment_id),
        };
    }

    /**
     * {@inheritDoc CoreStore.currentSegment}
     */
    currentSegment(conversation: string): TranscriptSegment | null {
        const row = this.get(
            `
                SELECT * FROM core_transcript_segment
                WHERE conversation = ?
                ORDER BY seq DESC
                LIMIT 1
            `,
            conversation,
        );
        return row ? toSegment(row) : null;
    }

    /**
     * {@inheritDoc CoreStore.startSegment}
     *
     * 实现：段落序号取这段对话已有段落的最大序号加一。
     */
    startSegment(
        input: { conversation: string; reason: SegmentReason },
        at: number,
    ): TranscriptSegment {
        const id = randomUUID();
        this.run(
            `
                INSERT INTO core_transcript_segment (id, conversation, seq, reason, started_at)
                VALUES (
                    ?,
                    ?,
                    (
                        SELECT COALESCE(MAX(seq), 0) + 1 FROM core_transcript_segment
                        WHERE conversation = ?
                    ),
                    ?,
                    ?
                )
            `,
            id,
            input.conversation,
            input.conversation,
            input.reason,
            at,
        );
        return toSegment(this.get('SELECT * FROM core_transcript_segment WHERE id = ?', id)!);
    }

    /**
     * {@inheritDoc CoreStore.appendTranscript}
     */
    appendTranscript(
        input: { segmentId: string; runId: string | null; message: ModelMessage },
        at: number,
    ): TranscriptEntry {
        this.run(
            `
                INSERT INTO core_transcript (segment_id, seq, run_id, created_at, message)
                VALUES (
                    ?,
                    (SELECT COALESCE(MAX(seq), 0) + 1 FROM core_transcript WHERE segment_id = ?),
                    ?,
                    ?,
                    ?
                )
            `,
            input.segmentId,
            input.segmentId,
            input.runId,
            at,
            JSON.stringify(input.message),
        );
        const row = this.get(
            `
                SELECT * FROM core_transcript
                WHERE segment_id = ?
                ORDER BY seq DESC
                LIMIT 1
            `,
            input.segmentId,
        )!;
        return toTranscriptEntry(row);
    }

    /**
     * {@inheritDoc CoreStore.listTranscript}
     */
    listTranscript(segmentId: string): TranscriptEntry[] {
        return this.all(
            'SELECT * FROM core_transcript WHERE segment_id = ? ORDER BY seq',
            segmentId,
        ).map(toTranscriptEntry);
    }

    /**
     * {@inheritDoc CoreStore.createOutbound}
     *
     * 实现：在同一事务里分配到达序号并写入。
     */
    createOutbound(
        input: { runId: string; channel: string; text: string } & Partial<
            Omit<OutboundDraft, 'text'>
        >,
        at: number,
    ): OutboundRecord {
        return this.transaction(() => {
            const id = randomUUID();
            this.run(
                `
                    INSERT INTO core_outbound (
                        id, feed_seq, run_id, channel, kind, text, title, file_id, status,
                        created_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'intent', ?)
                `,
                id,
                this.nextFeedSeq(),
                input.runId,
                input.channel,
                input.kind ?? 'text',
                input.text,
                input.title ?? null,
                input.fileId ?? null,
                at,
            );
            return this.getOutbound(id)!;
        });
    }

    /**
     * {@inheritDoc CoreStore.saveFile}
     *
     * 实现：编号随机生成，撞上已有编号时重新生成。
     */
    saveFile(input: NewFile, at: number): FileRecord {
        return this.transaction(() => {
            let id = shortId('f_', 8);
            while (this.get('SELECT 1 FROM core_file WHERE id = ?', id)) {
                id = shortId('f_', 8);
            }
            this.run(
                `
                    INSERT INTO core_file (id, sha256, name, mime, size, source, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                `,
                id,
                input.sha256,
                input.name,
                input.mime,
                input.size,
                input.source,
                at,
            );
            return this.getFile(id)!;
        });
    }

    /**
     * {@inheritDoc CoreStore.getFile}
     */
    getFile(id: string): FileRecord | null {
        const row = this.get('SELECT * FROM core_file WHERE id = ?', id);
        return row ? toFile(row) : null;
    }

    /**
     * {@inheritDoc CoreStore.findFile}
     */
    findFile(sha256: string, name: string): FileRecord | null {
        const row = this.get(
            `
                SELECT * FROM core_file
                WHERE sha256 = ? AND name = ?
                ORDER BY created_at, rowid
                LIMIT 1
            `,
            sha256,
            name,
        );
        return row ? toFile(row) : null;
    }

    /**
     * {@inheritDoc CoreStore.createTask}
     *
     * 实现：编号随机生成，撞上已有编号时重新生成。
     */
    createTask(
        input: Pick<
            TaskRecord,
            'channel' | 'title' | 'brief' | 'runner' | 'dir' | 'createdByRunId'
        >,
        at: number,
    ): TaskRecord {
        return this.transaction(() => {
            let id = shortId('t_', 6);
            while (this.get('SELECT 1 FROM core_task WHERE id = ?', id)) {
                id = shortId('t_', 6);
            }
            this.run(
                `
                    INSERT INTO core_task (
                        id, channel, title, brief, runner, status, dir, created_by_run_id,
                        created_at, updated_at
                    )
                    VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?, ?)
                `,
                id,
                input.channel,
                input.title,
                input.brief,
                input.runner,
                input.dir,
                input.createdByRunId,
                at,
                at,
            );
            return this.getTask(id)!;
        });
    }

    /**
     * {@inheritDoc CoreStore.updateTask}
     */
    updateTask(
        id: string,
        patch: Partial<Pick<TaskRecord, 'status' | 'threadId' | 'dir'>>,
        at: number,
    ): TaskRecord {
        const current = this.getTask(id);
        if (!current) {
            throw new Error(`Task ${id} does not exist.`);
        }
        this.run(
            'UPDATE core_task SET status = ?, thread_id = ?, dir = ?, updated_at = ? WHERE id = ?',
            patch.status ?? current.status,
            patch.threadId === undefined ? current.threadId : patch.threadId,
            patch.dir ?? current.dir,
            at,
            id,
        );
        return this.getTask(id)!;
    }

    /**
     * {@inheritDoc CoreStore.getTask}
     */
    getTask(id: string): TaskRecord | null {
        const row = this.get(`SELECT ${TASK_COLUMNS} FROM core_task WHERE id = ?`, id);
        return row ? toTask(row) : null;
    }

    /**
     * {@inheritDoc CoreStore.listTasks}
     */
    listTasks(limit: number): TaskRecord[] {
        return this.all(
            `SELECT ${TASK_COLUMNS} FROM core_task ORDER BY updated_at DESC LIMIT ?`,
            limit,
        ).map(toTask);
    }

    /**
     * {@inheritDoc CoreStore.startTaskTurn}
     *
     * 实现：在同一事务里取当前最大轮次加 1。
     */
    startTaskTurn(
        input: {
            readonly taskId: string;
            readonly input: string;
            readonly runId: string | null;
            readonly config: TaskRunnerConfig | null;
        },
        at: number,
    ): TaskTurnRecord {
        return this.transaction(() => {
            const next = this.get(
                'SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM core_task_turn WHERE task_id = ?',
                input.taskId,
            )!;
            const seq = Number(next.seq);
            this.run(
                `
                    INSERT INTO core_task_turn (
                        task_id, seq, run_id, input, config, status, started_at
                    )
                    VALUES (?, ?, ?, ?, ?, 'running', ?)
                `,
                input.taskId,
                seq,
                input.runId,
                input.input,
                input.config ? JSON.stringify(input.config) : null,
                at,
            );
            return this.getTaskTurn(input.taskId, seq)!;
        });
    }

    /**
     * {@inheritDoc CoreStore.finishTaskTurn}
     *
     * 实现：只更新仍为 `running` 的一轮，没有更新到任何行就抛错。
     */
    finishTaskTurn(
        taskId: string,
        seq: number,
        finish: TaskTurnFinish,
        at: number,
    ): TaskTurnRecord {
        const result = this.run(
            `
                UPDATE core_task_turn
                SET status = ?, ended_at = ?, final_text = ?, report = ?, deliverables = ?,
                    error = ?, tokens_in = ?, tokens_out = ?
                WHERE task_id = ? AND seq = ? AND status = 'running'
            `,
            finish.status,
            at,
            finish.finalText,
            finish.report ? JSON.stringify(finish.report) : null,
            JSON.stringify(finish.deliverables),
            finish.error ? JSON.stringify(finish.error) : null,
            finish.tokensIn,
            finish.tokensOut,
            taskId,
            seq,
        );
        if (result.changes === 0) {
            throw new Error(`Turn ${seq} of task ${taskId} is not running.`);
        }
        return this.getTaskTurn(taskId, seq)!;
    }

    /**
     * {@inheritDoc CoreStore.listTaskTurns}
     */
    listTaskTurns(taskId: string): TaskTurnRecord[] {
        return this.all('SELECT * FROM core_task_turn WHERE task_id = ? ORDER BY seq', taskId).map(
            toTaskTurn,
        );
    }

    /**
     * {@inheritDoc CoreStore.appendTaskItem}
     *
     * 实现：在同一事务里取当前最大序号加 1。
     */
    appendTaskItem(input: NewTaskItem): TaskItemRecord {
        return this.transaction(() => {
            const next = this.get(
                'SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM core_task_item WHERE task_id = ?',
                input.taskId,
            )!;
            const seq = Number(next.seq);
            this.run(
                `
                    INSERT INTO core_task_item (task_id, seq, turn_seq, at, kind, text)
                    VALUES (?, ?, ?, ?, ?, ?)
                `,
                input.taskId,
                seq,
                input.turnSeq,
                input.at,
                input.kind,
                input.text,
            );
            return { ...input, seq };
        });
    }

    /**
     * {@inheritDoc CoreStore.listTaskItems}
     */
    listTaskItems(taskId: string, limit: number): TaskItemRecord[] {
        const rows = this.all(
            'SELECT * FROM core_task_item WHERE task_id = ? ORDER BY seq DESC LIMIT ?',
            taskId,
            limit,
        );
        return rows.reverse().map((row) => ({
            taskId: String(row.task_id),
            seq: Number(row.seq),
            turnSeq: Number(row.turn_seq),
            at: Number(row.at),
            kind: String(row.kind),
            text: String(row.text),
        }));
    }

    /**
     * 读取任务的一轮。
     *
     * @param taskId - 任务编号。
     * @param seq - 第几轮。
     * @returns 这一轮；不存在时为 null。
     */
    private getTaskTurn(taskId: string, seq: number): TaskTurnRecord | null {
        const row = this.get(
            'SELECT * FROM core_task_turn WHERE task_id = ? AND seq = ?',
            taskId,
            seq,
        );
        return row ? toTaskTurn(row) : null;
    }

    /**
     * 把 `core_event` 的一行转成事件记录，附件换成文件记录。
     *
     * @param row - 查询结果行。
     * @returns 事件记录。
     */
    private eventFrom(row: Row): CoreEventRecord {
        const fileIds = parseJson<string[]>(row.attachments) ?? [];
        return {
            id: String(row.id),
            ts: Number(row.ts),
            source: String(row.source) as CoreEventRecord['source'],
            channel: String(row.channel),
            kind: String(row.kind) as CoreEventRecord['kind'],
            text: String(row.text),
            attachments: fileIds
                .map((fileId) => this.getFile(fileId))
                .filter((file): file is FileRecord => file !== null),
            dedupeKey: nullableString(row.dedupe_key),
            claimedRunId: nullableString(row.claimed_run_id),
            claimedAt: nullableNumber(row.claimed_at),
            task:
                row.task_id === null || row.task_id === undefined
                    ? null
                    : { taskId: String(row.task_id), turn: Number(row.task_turn) },
        };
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
        const fileId = nullableString(row.file_id);
        return {
            id: String(row.id),
            runId: String(row.run_id),
            channel: String(row.channel),
            kind: String(row.kind) as OutboundRecord['kind'],
            text: String(row.text),
            title: nullableString(row.title),
            file: fileId ? this.getFile(fileId) : null,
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
 * 把一行转成对话记录段落。
 *
 * @param row - `core_transcript_segment` 的一行。
 * @returns 段落。
 */
function toSegment(row: Row): TranscriptSegment {
    return {
        id: String(row.id),
        conversation: String(row.conversation),
        seq: Number(row.seq),
        reason: String(row.reason) as SegmentReason,
        startedAt: Number(row.started_at),
    };
}

/**
 * 把一行转成对话记录。
 *
 * @param row - `core_transcript` 的一行。
 * @returns 对话记录。
 */
function toTranscriptEntry(row: Row): TranscriptEntry {
    return {
        segmentId: String(row.segment_id),
        seq: Number(row.seq),
        runId: nullableString(row.run_id),
        createdAt: Number(row.created_at),
        message: parseJson<ModelMessage>(row.message)!,
    };
}

/**
 * 判断一条事件是不是需要被运行读取的消息：某个人发来的消息，或者任务通知。
 *
 * @param event - 事件的来源和种类。
 * @returns 种类为 `message`、来源为 `person` 或 `task` 时为 true。
 */
function needsClaim(event: Pick<NewEvent, 'source' | 'kind'>): boolean {
    return event.kind === 'message' && (event.source === 'person' || event.source === 'task');
}

/**
 * 把 `core_file` 的一行转成文件记录。
 *
 * @param row - 查询结果行。
 * @returns 文件记录。
 */
function toFile(row: Row): FileRecord {
    return {
        id: String(row.id),
        sha256: String(row.sha256),
        name: String(row.name),
        mime: String(row.mime),
        size: Number(row.size),
        source: String(row.source) as FileRecord['source'],
        createdAt: Number(row.created_at),
    };
}

/**
 * 把 `core_task` 的一行转成任务。
 *
 * @param row - 查询结果行。
 * @returns 任务。
 */
function toTask(row: Row): TaskRecord {
    return {
        id: String(row.id),
        channel: String(row.channel),
        title: String(row.title),
        brief: String(row.brief),
        runner: String(row.runner),
        config: parseJson<TaskRunnerConfig>(row.config),
        threadId: nullableString(row.thread_id),
        status: String(row.status) as TaskRecord['status'],
        dir: String(row.dir),
        createdByRunId: String(row.created_by_run_id),
        createdAt: Number(row.created_at),
        updatedAt: Number(row.updated_at),
    };
}

/**
 * 把 `core_task_turn` 的一行转成任务的一轮。
 *
 * @param row - 查询结果行。
 * @returns 任务的一轮。
 */
function toTaskTurn(row: Row): TaskTurnRecord {
    return {
        taskId: String(row.task_id),
        seq: Number(row.seq),
        runId: nullableString(row.run_id),
        input: String(row.input),
        config: parseJson<TaskRunnerConfig>(row.config),
        status: String(row.status) as TaskTurnRecord['status'],
        startedAt: Number(row.started_at),
        endedAt: nullableNumber(row.ended_at),
        finalText: nullableString(row.final_text),
        report: parseJson<TaskReport>(row.report),
        deliverables: parseJson<TaskDeliverable[]>(row.deliverables) ?? [],
        error: parseJson<RunError>(row.error),
        tokensIn: Number(row.tokens_in),
        tokensOut: Number(row.tokens_out),
    };
}

/**
 * 生成短编号，模型和人都容易引用。
 *
 * @param prefix - 前缀，例如 `f_`、`t_`。
 * @param length - 十六进制部分的长度。
 * @returns 例如 `f_3a9c51d2`。
 */
function shortId(prefix: string, length: number): string {
    return `${prefix}${randomUUID().replaceAll('-', '').slice(0, length)}`;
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
        activityId: nullableString(row.activity_id) ?? String(row.id),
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
