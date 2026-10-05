import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { Context as KoishiContext } from 'koishi';
vi.mock('koishi', async () => (await import('node:module')).createRequire(import.meta.url)('koishi'));
import { apply, inject, type Config } from '../../../src/plugins/chaoxing/index.js';
import { ChaoxingTaskStore, ensureChaoxingTables } from '../../../src/plugins/chaoxing/store.js';
import { ChaoxingStudyRunner } from '../../../src/plugins/chaoxing/study-runner.js';
import { ChaoxingWorker } from '../../../src/plugins/chaoxing/worker.js';
import { ChaoxingOwnerCoordinator } from '../../../src/plugins/chaoxing/owner-coordinator.js';
import { ChaoxingRuntimeStoppedError } from '../../../src/plugins/chaoxing/runtime-lifetime.js';

const require = createRequire(import.meta.url);
const { Context } = require('koishi') as { Context: new () => KoishiContext };
const { default: SQLite } = require('@koishijs/plugin-database-sqlite');
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

it('drains an active worker through consecutive Koishi reloads before recovering its persisted progress', async () => {
  mkdirSync(resolve('.runtime/tmp'), { recursive: true });
  const directory = mkdtempSync(resolve('.runtime/tmp/chaoxing-reload-'));
  const app = new Context();
  const gate = deferred();
  const entered = deferred();
  const workers: ChaoxingWorker[] = [];
  const send = vi.fn(async () => []);
  app.provide('server', { get: () => {}, post: () => {} } as never);
  app.provide('puppeteer', {} as never);
  app.provide('nativeFeatureChat', { registerCapability: () => () => {} } as never);
  app.bots.push({ platform: 'onebot', sendMessage: send } as never);
  let working: Promise<boolean> | undefined;
  let fork: ReturnType<KoishiContext['plugin']> | undefined;
  const start = vi.spyOn(ChaoxingWorker.prototype, 'start').mockImplementation(function (this: ChaoxingWorker) { workers.push(this); });
  const progress = { courseName: '课程', chapterIndex: 2, attachmentIndex: 1, completedTasks: 3, skippedTasks: 0 };
  let study: ReturnType<typeof vi.spyOn> | undefined;
  try {
    app.plugin(SQLite, { path: resolve(directory, 'jobs.db') });
    await app.start();
    ensureChaoxingTables(app);
    await (app.model as unknown as { prepared(): Promise<void> }).prepared();
    const store = new ChaoxingTaskStore(app.database as never);
    const job = await store.createJob({ ownerKey: 'onebot:1', platform: 'onebot', qqUserId: '1', channelId: '2' }, 'study', { courseId: 'course', classId: 'class' }, 1);
    let runs = 0;
    study = vi.spyOn(ChaoxingStudyRunner.prototype, 'runStudy').mockImplementation(async current => {
      runs += 1;
      if (runs === 1) {
        await store.updateJobProgress(current.id, progress, 2);
        entered.resolve();
        await gate.promise;
      } else {
        expect(JSON.parse(current.progressJson)).toEqual(progress);
      }
      return progress;
    });
    vi.useFakeTimers();
    const config: Config = { publicBaseUrl: 'https://example.test', credentialKekPath: resolve(directory, 'key'), workerPollIntervalMs: 1000 };
    const plugin = { name: 'chaoxing-reload-test', inject: [...inject.required], apply };
    fork = app.plugin(plugin, config);
    await app.lifecycle.flush();
    expect(workers).toHaveLength(1);
    working = workers[0]!.runOnce();
    await entered.promise;
    fork!.update({ ...config, workerPollIntervalMs: 2000 });
    await Promise.resolve();
    await Promise.resolve();
    expect(workers).toHaveLength(1);
    expect((await store.getJob(job.id))?.status).toBe('running');
    expect(send).not.toHaveBeenCalled();
    fork!.update({ ...config, workerPollIntervalMs: 3000 });
    gate.resolve();
    await working;
    await app.lifecycle.flush();
    expect(workers).toHaveLength(2);
    expect((await store.getJob(job.id))?.status).toBe('queued');
    expect(await workers[0]!.runOnce()).toBe(false);
    expect(send).not.toHaveBeenCalled();
    await workers[1]!.runOnce();
    expect((await store.getJob(job.id))?.status).toBe('succeeded');
    expect(runs).toBe(2);
    expect(send).toHaveBeenCalledExactlyOnceWith('2', expect.stringContaining('处理 3 项'));
  } finally {
    gate.resolve();
    await working;
    fork?.dispose();
    await app.lifecycle.flush();
    vi.useRealTimers();
    await app.stop();
    start.mockRestore();
    study?.mockRestore();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('stops accepting account work and cancels queued work while draining the current operation', async () => {
  const coordinator = new ChaoxingOwnerCoordinator();
  const gate = deferred();
  const entered = deferred();
  const current = coordinator.run('owner', async () => { entered.resolve(); await gate.promise; return 'complete'; });
  await entered.promise;
  const queued = vi.fn(async () => 'queued');
  const pending = coordinator.run('owner', queued);
  const rejection = expect(pending).rejects.toBeInstanceOf(ChaoxingRuntimeStoppedError);
  let stopped = false;
  const shutdown = coordinator.stop().then(() => { stopped = true; });
  await expect(coordinator.run('other-owner', queued)).rejects.toBeInstanceOf(ChaoxingRuntimeStoppedError);
  expect(stopped).toBe(false);
  gate.resolve();
  expect(await current).toBe('complete');
  await rejection;
  await shutdown;
  expect(queued).not.toHaveBeenCalled();
});
