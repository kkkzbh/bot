import { z } from 'zod';

const canonicalGroupIdSchema = z.string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[^:\s,]+$/, 'must be a canonical group id without a scope prefix');

const aliasSchema = z.string().trim().min(1).max(80);

function addDuplicateIssues(
  values: readonly string[],
  path: (string | number)[],
  context: z.RefinementCtx,
  normalize: (value: string) => string,
): void {
  const seen = new Map<string, number>();
  for (const [index, value] of values.entries()) {
    const identity = normalize(value);
    const previous = seen.get(identity);
    if (previous !== undefined) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: [...path, index],
        message: `duplicate value also used at index ${previous}`,
      });
      continue;
    }
    seen.set(identity, index);
  }
}

const naturalTriggerConfigObjectSchema = z.object({
  enabled: z.boolean(),
  allowedGroupIds: z.array(canonicalGroupIdSchema).max(500),
  voiceAdmission: z.object({
    enabled: z.boolean(),
  }).strict(),
  mechanisms: z.object({
    quote: z.object({
      enabled: z.boolean(),
    }).strict(),
    alias: z.object({
      enabled: z.boolean(),
      aliases: z.array(aliasSchema).max(100),
    }).strict(),
    heuristic: z.object({
      enabled: z.boolean(),
    }).strict(),
    focus: z.object({
      enabled: z.boolean(),
      windowMs: z.number().int().nonnegative().max(86_400_000),
    }).strict(),
    activity: z.object({
      enabled: z.boolean(),
      lowerLimit: z.number().min(0).max(1),
      upperLimit: z.number().min(0).max(1),
    }).strict(),
    random: z.object({
      enabled: z.boolean(),
      probability: z.number().min(0).max(1),
    }).strict(),
  }).strict(),
  pacing: z.object({
    minReplyIntervalMs: z.number().int().nonnegative().max(3_600_000),
    debounceMs: z.number().int().nonnegative().max(60_000),
    maxDebounceMs: z.number().int().nonnegative().max(300_000),
    cooldownMs: z.number().int().nonnegative().max(86_400_000),
    maxPerHour: z.number().int().nonnegative().max(1_000),
  }).strict(),
  antiSpam: z.object({
    enabled: z.boolean(),
    windowMs: z.number().int().positive().max(3_600_000),
    threshold: z.number().int().positive().max(10_000),
    muteMs: z.number().int().nonnegative().max(86_400_000),
  }).strict(),
}).strict();

export const naturalTriggerConfigSchema = naturalTriggerConfigObjectSchema.superRefine(
  (config, context) => {
    const { activity } = config.mechanisms;
    if (activity.lowerLimit > activity.upperLimit) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['mechanisms', 'activity', 'upperLimit'],
        message: 'must not be lower than lowerLimit',
      });
    }
    if (config.pacing.maxDebounceMs < config.pacing.debounceMs) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['pacing', 'maxDebounceMs'],
        message: 'must not be shorter than debounceMs',
      });
    }
    addDuplicateIssues(
      config.allowedGroupIds,
      ['allowedGroupIds'],
      context,
      (value) => value,
    );
    addDuplicateIssues(
      config.mechanisms.alias.aliases,
      ['mechanisms', 'alias', 'aliases'],
      context,
      (value) => value.toLocaleLowerCase(),
    );
  },
);
export type NaturalTriggerConfig = z.infer<typeof naturalTriggerConfigSchema>;

export interface NaturalTriggerRuntimeSnapshot {
  config: NaturalTriggerConfig;
  allowedGroupIds: ReadonlySet<string>;
}
