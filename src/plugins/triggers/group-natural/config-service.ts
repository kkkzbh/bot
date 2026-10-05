import { naturalTriggerConfigSchema, type NaturalTriggerConfig, type NaturalTriggerRuntimeSnapshot } from './config.js';

/** One immutable snapshot per plugin lifecycle; native Config owns persistence. */
export class NaturalTriggerConfigService {
  private readonly snapshot: NaturalTriggerRuntimeSnapshot;

  constructor(config: NaturalTriggerConfig) {
    const validated = naturalTriggerConfigSchema.parse(config);
    this.snapshot = Object.freeze({
      config: deepFreeze(validated),
      allowedGroupIds: new Set(validated.allowedGroupIds),
    });
  }

  getRuntimeSnapshot(): NaturalTriggerRuntimeSnapshot {
    return this.snapshot;
  }
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const entry of Object.values(value as Record<string, unknown>)) deepFreeze(entry);
  }
  return value;
}
