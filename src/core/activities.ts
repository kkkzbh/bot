/**
 * 活动：一件事从对方开口到办完的全部运行，以及其间派出的任务轮次，供网页的活动页查看。
 *
 * 运行怎样归到活动见 {@link RunRecord.activityId}。本文件只定义活动的结构和状态的算法，查询
 * 由运行时完成。
 */
import type {
    CoreEventRecord,
    RunContext,
    RunRecord,
    RunStatus,
    RunStepRecord,
    TaskRecord,
    TaskTurnRecord,
} from './store/types.js';

/**
 * 活动的状态。
 *
 * - `running`：有运行正在进行。
 * - `waiting`：运行都结束了，但活动里派出的任务还在做，做完会唤醒新的运行。
 * - 其他：最后一次运行的状态。
 */
export type ActivityStatus = RunStatus | 'waiting';

/** 活动列表中的一项。 */
export interface ActivitySummary {
    /** 活动编号，即第一次运行的编号。 */
    readonly id: string;
    /** 所属渠道。 */
    readonly channel: string;
    /** 第一次运行的触发消息正文；事件不存在时为 null。 */
    readonly title: string | null;
    /** 状态。 */
    readonly status: ActivityStatus;
    /** 最后一次运行正常结束，却留下了没有经过 `send` 的文字，对方什么也没收到。 */
    readonly unsent: boolean;
    /** 第一次运行的开始时间。 */
    readonly startedAt: number;
    /** 最后一次运行的开始时间。 */
    readonly lastAt: number;
    /** 最后一次运行的结束时间；还有运行在进行时为 null。 */
    readonly endedAt: number | null;
    /** 运行次数。 */
    readonly runs: number;
    /** 全部运行的输入 tokens 合计。 */
    readonly tokensIn: number;
    /** 全部运行的输出 tokens 合计。 */
    readonly tokensOut: number;
}

/** 活动里的一次运行。 */
export interface ActivityRun {
    /** 运行记录。 */
    readonly run: RunRecord;
    /** 触发这次运行的事件；不存在时为 null。 */
    readonly trigger: CoreEventRecord | null;
    /** 按序号排列的步骤。 */
    readonly steps: RunStepRecord[];
    /** 运行加载的上下文；运行在加载上下文之前就失败时为 null。 */
    readonly context: RunContext | null;
}

/** 指向某个活动里的一次运行。 */
export interface ActivityLink {
    /** 活动编号。 */
    readonly activityId: string;
    /** 运行编号。 */
    readonly runId: string;
    /** 活动第一次运行的触发消息正文；不存在时为 null。 */
    readonly title: string | null;
}

/** 任务一轮的来龙去脉：谁发起的，通知由谁处理。 */
export interface TaskTurnLinks {
    /** 发起这一轮的运行；没有记录时为 null。 */
    readonly startedIn: ActivityLink | null;
    /** 读取这一轮通知的运行；还没结束或通知还没被读取时为 null。 */
    readonly handledBy: ActivityLink | null;
}

/** 和活动有关的任务一轮。 */
export interface ActivityTaskTurn extends TaskTurnLinks {
    /** 任务。 */
    readonly task: TaskRecord;
    /** 这一轮。 */
    readonly turn: TaskTurnRecord;
}

/** 一个活动的详情。 */
export interface ActivityDetail {
    /** 概要。 */
    readonly summary: ActivitySummary;
    /** 按开始先后排列的运行。 */
    readonly runs: ActivityRun[];
    /** 活动里发起的、或通知在活动里处理的任务轮次，按开始先后排列。 */
    readonly turns: ActivityTaskTurn[];
}

/**
 * 算出活动的概要。
 *
 * @param runs - 活动的全部运行，按开始先后排列，至少一次。
 * @param turns - 和活动有关的任务轮次。
 * @param title - 第一次运行的触发消息正文。
 * @returns 概要。
 */
export function summarizeActivity(
    runs: readonly RunRecord[],
    turns: readonly TaskTurnRecord[],
    title: string | null,
): ActivitySummary {
    const first = runs[0]!;
    const last = runs.at(-1)!;
    const running = runs.some((run) => run.status === 'running');
    const waiting = turns.some((turn) => turn.status === 'running');
    return {
        id: first.activityId,
        channel: first.channel,
        title,
        status: running ? 'running' : waiting ? 'waiting' : last.status,
        unsent: !running && !waiting && last.status === 'completed' && Boolean(last.finalText),
        startedAt: first.startedAt,
        lastAt: last.startedAt,
        endedAt: running ? null : last.endedAt,
        runs: runs.length,
        tokensIn: runs.reduce((sum, run) => sum + run.tokensIn, 0),
        tokensOut: runs.reduce((sum, run) => sum + run.tokensOut, 0),
    };
}
