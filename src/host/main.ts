/**
 * qqbot-core 进程入口：读取配置，组装存储、模型、渠道和运行时，启动 HTTP 服务，
 * 收到 SIGINT 或 SIGTERM 时优雅退出。
 */
import { FileLibrary } from '../core/files.js';
import { AgentRuntime } from '../core/runtime.js';
import { WEB_CHANNEL, WebChannel } from './channels/web.js';
import { environmentNote, loadHostConfig, loadProfile, shellEnvironment } from './config.js';
import { createHttpServer } from './http.js';
import { ModelImages } from './images.js';
import { OpenAiChatModel } from './model/openai-chat.js';
import { SqliteCoreStore } from './sqlite-store.js';
import { CodexTaskRunner } from './tasks/codex.js';

/**
 * 输出一行带 `[qqbot-core]` 前缀的日志。
 *
 * @param level - 级别；`error` 写到标准错误。
 * @param message - 日志内容。
 * @param error - 附带的错误；有调用栈时输出调用栈。
 */
function log(level: 'info' | 'error', message: string, error?: unknown): void {
    const detail =
        error instanceof Error
            ? ` ${error.stack ?? error.message}`
            : error === undefined
              ? ''
              : ` ${String(error)}`;
    (level === 'error' ? console.error : console.log)(`[qqbot-core] ${level} ${message}${detail}`);
}

/**
 * 启动服务：组装部件，开始监听，再处理上次没完成的运行和未读消息。
 *
 * 退出顺序：先停止接受连接并断开现有连接，再停止运行时（进行中的运行记为中断），最后关闭
 * 数据库。
 *
 * @throws 配置、人设或数据库无效，或端口无法监听时抛出。
 */
async function main(): Promise<void> {
    const config = loadHostConfig(process.env, __dirname);
    const { profile, webPerson } = loadProfile(config.profilePath);
    const store = new SqliteCoreStore(config.databasePath, {
        onCommitError: (error) => log('error', 'database commit failed', error),
    });
    const files = new FileLibrary(store, config.filesDir);
    const images = new ModelImages(files, (message, error) => log('error', message, error));
    const shellEnv = shellEnvironment(process.env);
    const codex = config.codex
        ? new CodexTaskRunner({ ...config.codex, env: shellEnv, log })
        : null;
    const runtime = new AgentRuntime({
        store,
        model: new OpenAiChatModel({ ...config.model, imageUrl: (part) => images.dataUrl(part) }),
        channels: { [WEB_CHANNEL]: new WebChannel(webPerson) },
        profile,
        limits: config.limits,
        compaction: config.compaction,
        files,
        workspaceRoot: config.workspaceDir,
        environment: environmentNote(process.env),
        shellEnv,
        taskRunner: codex,
        logError: (message, error) => log('error', message, error),
    });
    const server = createHttpServer({
        runtime,
        webDir: config.webDir,
        logError: (message, error) => log('error', message, error),
    });
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(config.port, config.host, () => resolve());
    });
    const url = `http://${config.host}:${config.port}/agent/`;
    const tasks = config.codex ? `codex:${config.codex.model}/${config.codex.effort}` : 'off';
    log(
        'info',
        `listening on ${url} model=${config.model.model} tasks=${tasks} data=${config.dataDir}`,
    );
    runtime.recover();

    let stopping = false;
    /** 优雅退出；重复收到信号时只执行一次。 */
    const shutdown = async (signal: string) => {
        if (stopping) {
            return;
        }
        stopping = true;
        log('info', `received ${signal}, stopping`);
        server.close();
        server.closeAllConnections();
        await runtime.stop();
        codex?.close();
        store.close();
        process.exit(0);
    };
    process.on('SIGINT', () => void shutdown('SIGINT'));
    process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((error) => {
    log('error', 'failed to start', error);
    process.exit(1);
});
