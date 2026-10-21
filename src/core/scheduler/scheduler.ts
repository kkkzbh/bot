/**
 * 运行调度：保证同一时间只有一次运行，空闲且有未读消息时立即开始下一次运行。
 *
 * 运行期间到达的主人消息不由调度器处理：它们保持未读，由主智能体循环在一批工具执行完后
 * 插进当前运行；运行结束时仍未读的，再开始下一次运行。
 */

/** 取消原因：主人停止了这次运行。 */
export const OWNER_INTERRUPT = 'owner_interrupt';
/** 取消原因：服务正在停止。 */
export const SHUTDOWN = 'shutdown';

/** 运行被取消的原因。 */
export type AbortReason = typeof OWNER_INTERRUPT | typeof SHUTDOWN;

/** 当前运行的取消控制。 */
export class RunHandle {
    /** 用于取消这次运行；取消原因是 {@link OWNER_INTERRUPT} 或 {@link SHUTDOWN}。 */
    readonly controller = new AbortController();

    /** 取消原因；还没取消时为 null。 */
    get abortReason(): AbortReason | null {
        return this.controller.signal.aborted ? this.controller.signal.reason : null;
    }

    /**
     * 确认运行仍然有效，在真正发出消息之前调用，保证被取消的运行发不出声音。
     *
     * @throws 运行已被主人停止或服务正在停止时抛出。
     */
    assertActive(): void {
        if (this.abortReason === OWNER_INTERRUPT) {
            throw new Error('主人已停止本轮，不再发送。');
        }
        if (this.abortReason === SHUTDOWN) {
            throw new Error('服务正在停止，不再发送。');
        }
    }
}

/** 调度器的配置。 */
export interface TurnSchedulerOptions {
    /** 是否有需要运行处理的工作，即是否还有未读的主人消息。 */
    readonly hasPendingWork: () => boolean;
    /** 执行一次运行；返回的 Promise 结束即表示运行结束。 */
    readonly execute: (handle: RunHandle) => Promise<void>;
    /** `execute` 意外抛错时调用；调度器本身继续工作。 */
    readonly onError: (error: unknown) => void;
}

/**
 * 一次只执行一次运行的调度器。
 *
 * 收到通知后在当前同步代码执行完时检查：没有运行在执行、且有待处理工作，就开始一次运行。
 * 同一时刻连续到达的几条消息因此会进入同一次运行。运行结束后再检查一次，把运行期间没被
 * 插进去的消息接着处理掉。
 */
export class TurnScheduler {
    /** 正在执行的运行及其完成信号；空闲时为 null。 */
    private active: { readonly handle: RunHandle; readonly done: Promise<void> } | null = null;
    /** 是否已经安排了一次启动检查。 */
    private scheduled = false;
    /** 是否已经停止；停止后不再开始新的运行。 */
    private stopped = false;
    /** 等待调度器空闲的回调。 */
    private readonly idleWaiters: Array<() => void> = [];

    /**
     * @param options - 待处理工作的判断、运行执行函数和错误回调。
     */
    constructor(private readonly options: TurnSchedulerOptions) {}

    /**
     * 通知调度器有新的主人消息。空闲时会开始一次运行；正在运行时什么也不做，消息留给
     * 当前运行插话或下一次运行处理。
     */
    notify(): void {
        if (this.stopped) {
            return;
        }
        this.schedule();
    }

    /**
     * 主人停止当前运行：取消正在进行的模型请求，运行在当前工具执行完后结束。
     *
     * @returns 有运行被停止时为 true；没有运行在执行时为 false。
     */
    interrupt(): boolean {
        const active = this.active;
        if (!active || active.handle.abortReason) {
            return false;
        }
        active.handle.controller.abort(OWNER_INTERRUPT);
        return true;
    }

    /**
     * 等待调度器空闲：没有运行在执行，也没有安排中的启动检查。
     *
     * @returns 空闲时完成的 Promise。
     */
    idle(): Promise<void> {
        if (this.isIdle()) {
            return Promise.resolve();
        }
        return new Promise((resolve) => this.idleWaiters.push(resolve));
    }

    /**
     * 停止调度：不再开始新的运行，以 {@link SHUTDOWN} 取消当前运行并等它结束。
     */
    async stop(): Promise<void> {
        this.stopped = true;
        const active = this.active;
        if (active) {
            active.handle.controller.abort(SHUTDOWN);
            await active.done;
        }
        this.releaseIdle();
    }

    /** 在当前同步代码执行完后检查一次是否要开始运行；重复调用只安排一次。 */
    private schedule(): void {
        if (this.scheduled) {
            return;
        }
        this.scheduled = true;
        queueMicrotask(() => {
            this.scheduled = false;
            this.startNext();
        });
    }

    /**
     * @returns 没有运行在执行、也没有安排中的启动检查时为 true。
     */
    private isIdle(): boolean {
        return this.active === null && !this.scheduled;
    }

    /** 调度器空闲或已停止时，唤醒所有等待空闲的调用方。 */
    private releaseIdle(): void {
        if (!this.isIdle() && !this.stopped) {
            return;
        }
        for (const resolve of this.idleWaiters.splice(0)) {
            resolve();
        }
    }

    /**
     * 在条件允许时开始下一次运行：没有停止、没有运行在执行、有待处理工作。
     *
     * 运行结束后会再次调用自己，处理运行期间到达但没被插进去的消息。
     */
    private startNext(): void {
        if (this.stopped || this.active || !this.options.hasPendingWork()) {
            this.releaseIdle();
            return;
        }
        const handle = new RunHandle();
        const done = this.options
            .execute(handle)
            .catch((error) => this.options.onError(error))
            .finally(() => {
                this.active = null;
                this.startNext();
            });
        this.active = { handle, done };
    }
}
