import { createKeyedStrandRunner } from '../../shared/outbound/strand.js';

export interface ToolExecutionPolicy {
  readOnly: boolean;
  resourceKey?: string;
}
const resources = createKeyedStrandRunner();

/** Unknown tool effects are serialized; concurrency requires an explicit read-only declaration. */
export async function executeToolBatch<T>(
  policies: readonly ToolExecutionPolicy[],
  execute: (index: number) => Promise<T>,
): Promise<T[]> {
  if (policies.every((policy) => policy.readOnly)) {
    const result: T[] = [];
    for (let offset = 0; offset < policies.length; offset += 4) {
      const batch = await Promise.allSettled(
        policies
          .slice(offset, offset + 4)
          .map((_, index) => execute(offset + index)),
      );
      const failed = batch.find((item) => item.status === 'rejected');
      if (failed?.status === 'rejected') throw failed.reason;
      result.push(
        ...batch.map((item) => (item as PromiseFulfilledResult<T>).value),
      );
    }
    return result;
  }
  const result: T[] = [];
  for (const [index, policy] of policies.entries()) {
    result.push(
      await resources.run(policy.resourceKey ?? 'shared-business-state', () =>
        execute(index),
      ),
    );
  }
  return result;
}
