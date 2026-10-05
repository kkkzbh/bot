import '../../support/koishi-command-fixture.js';
import { expect, it } from 'vitest';
import { ChaoxingTaskStore } from '../../../src/plugins/chaoxing/store.js';
import { defineChaoxingCommands, requiresChaoxingSession } from '../../../src/plugins/chaoxing/commands.js';
import { resolveFeatureCommand } from '../../support/koishi-command-fixture.js';

it('parses an explicit task number and keeps deletion available while studying', async () => {
  const resolve = (text: string) => resolveFeatureCommand(defineChaoxingCommands, text);
  const command = (await resolve('学习通删除任务 3'))!;
  expect(command).toEqual({ kind: 'job_delete', jobIds: [3] });
  expect(requiresChaoxingSession(command)).toBe(false);
  expect(await resolve('学习通删除任务 0')).toBeNull();
  expect(await resolve('学习通删除任务 3  5 #8 3')).toEqual({ kind: 'job_delete', jobIds: [3, 5, 8] });
  expect(await resolve('学习通删除任务 3 0')).toBeNull();
  expect(await resolve('学习通删除任务 3 9007199254740992')).toBeNull();
});

it.each(['queued', 'running', 'waiting_input', 'succeeded', 'failed', 'cancelled'])('deletes an owned %s task without allowing worker writes to revive it', async status => {
  const row: any = { id: 3, ownerKey: 'onebot:1', status, progressJson: '{}', updatedAt: 0, runAfter: 0 };
  const matches = (query: any) => Object.entries(query).every(([key, value]: [string, any]) => {
    if (typeof value !== 'object' || value === null) return row[key] === value;
    if ('$in' in value) return value.$in.includes(row[key]);
    if ('$ne' in value) return row[key] !== value.$ne;
    if ('$lte' in value) return row[key] <= value.$lte;
    throw new Error('unsupported test query');
  });
  const db = {
    get: async (_table: string, query: any) => matches(query) ? [{ ...row }] : [],
    set: async (_table: string, query: any, patch: any) => { if (matches(query)) Object.assign(row, patch); },
  };
  const store = new ChaoxingTaskStore(db as any);
  expect(await store.deleteJob('onebot:2', 3, 1)).toBe(false);
  expect(row.status).toBe(status);
  expect(await store.deleteJob('onebot:1', 3, 2)).toBe(true);
  await store.markJobRunning(3, 3);
  await store.updateJobProgress(3, { completedTasks: 99 }, 3);
  await store.finishJob(3, 'succeeded', {}, 3);
  await store.resumeJob(3, 3);
  await store.recoverInterruptedJobs(3);
  expect(row.status).toBe('deleted');
  expect(await store.listJobs('onebot:1')).toEqual([]);
  expect(await store.getJob(3)).toBeNull();
  expect(await store.nextQueuedJob(4)).toBeNull();
  expect(await store.deleteJob('onebot:1', 3, 5)).toBe(false);
});
