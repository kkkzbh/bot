import { expect, it } from 'vitest';
import { executeToolBatch } from '../src/plugins/reply/dialogue/tools.js';

it('bounds read concurrency and waits for in-flight reads before exposing failure', async () => {
  let active = 0;
  let peak = 0;
  let completed = 0;
  const error = new Error('source failed');
  await expect(
    executeToolBatch(
      Array.from({ length: 8 }, () => ({ readOnly: true })),
      async (index) => {
        peak = Math.max(peak, ++active);
        await new Promise((resolve) =>
          setTimeout(resolve, index === 0 ? 1 : 10),
        );
        active--;
        completed++;
        if (index === 0) throw error;
        return index;
      },
    ),
  ).rejects.toBe(error);
  expect(peak).toBe(4);
  expect(active).toBe(0);
  expect(completed).toBe(4);
});

it('serializes side effects across conversations sharing a resource', async () => {
  const order: string[] = [];
  const first = executeToolBatch(
    [{ readOnly: false, resourceKey: 'calendar' }],
    async () => {
      order.push('first:start');
      await new Promise((resolve) => setTimeout(resolve, 10));
      order.push('first:end');
    },
  );
  const second = executeToolBatch(
    [{ readOnly: false, resourceKey: 'calendar' }],
    async () => {
      order.push('second');
    },
  );
  await Promise.all([first, second]);
  expect(order).toEqual(['first:start', 'first:end', 'second']);
});
