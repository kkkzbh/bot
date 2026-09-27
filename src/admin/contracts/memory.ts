import { z } from 'zod';

const sensitivitySchema = z.enum(['open', 'private', 'sensitive']);
const diagnosticSchema = z.record(z.string(), z.unknown());

export const memoryUserKeySchema = z.string().regex(/^[a-z]+:\d+$/, 'invalid user key');
export const memoryIdSchema = z.coerce.number().int().positive();

export const memoryConsolidationResultSchema = z.object({
  trigger: z.enum(['schedule', 'manual']),
  startedAt: z.number(),
  finishedAt: z.number(),
  users: z.number(),
  merged: z.number(),
  decayed: z.number(),
  profiles: z.number(),
  reembedded: z.number(),
  failures: z.array(z.object({ userKey: z.string().nullable(), stage: z.string(), message: z.string(), diagnostic: diagnosticSchema })),
});

export const memoryOverviewResponseSchema = z.object({
  conversations: z.array(z.object({
    conversationKey: z.string(),
    enabled: z.boolean(),
    messages: z.number(),
    openTokens: z.number(),
    windowTokens: z.number().nullable(),
    doneToday: z.number(),
  })),
  totals: z.object({ messages: z.number(), users: z.number(), activeFacts: z.number(), episodes: z.number() }),
  segments: z.record(z.string(), z.number()),
  failedSegments: z.array(z.object({
    id: z.number(), conversationKey: z.string(), attempts: z.number(), closedAt: z.number().nullable(), lastError: diagnosticSchema.nullable(),
  })),
  consolidation: z.object({
    intervalDays: z.number(),
    lastRunAt: z.number().nullable(),
    nextRunAt: z.number().nullable(),
    running: z.boolean(),
    lastResult: memoryConsolidationResultSchema.nullable(),
    lastError: diagnosticSchema.nullable(),
  }),
});

export const memoryUserListResponseSchema = z.object({
  users: z.array(z.object({
    userKey: z.string(),
    displayName: z.string(),
    activeFacts: z.number(),
    updatedAt: z.number(),
  })),
});

export const memoryUserDetailResponseSchema = z.object({
  userKey: z.string(),
  displayName: z.string(),
  profile: z.string(),
  profileDirty: z.boolean(),
  privateOpen: z.boolean(),
  facts: z.array(z.object({
    id: z.number(),
    content: z.string(),
    category: z.string(),
    importance: z.number(),
    sensitivity: sensitivitySchema,
    origin: z.string(),
    validFrom: z.number(),
    invalidAt: z.number().nullable(),
    invalidReason: z.string().nullable(),
    recallCount: z.number(),
  })),
  episodes: z.array(z.object({
    id: z.number(),
    conversationKey: z.string(),
    summary: z.string(),
    endAt: z.number(),
    sensitivity: sensitivitySchema,
  })),
});

export const memoryUserQuerySchema = z.object({ query: z.string().trim().max(64).optional() }).strict();

export const memoryDeleteUserResponseSchema = z.object({ facts: z.number(), episodes: z.number(), messages: z.number() });

export type MemoryConsolidationResult = z.infer<typeof memoryConsolidationResultSchema>;
export type MemoryOverviewResponse = z.infer<typeof memoryOverviewResponseSchema>;
export type MemoryUserListResponse = z.infer<typeof memoryUserListResponseSchema>;
export type MemoryUserDetailResponse = z.infer<typeof memoryUserDetailResponseSchema>;
export type MemoryDeleteUserResponse = z.infer<typeof memoryDeleteUserResponseSchema>;

/** What the memory plugin offers the admin API. */
export interface MemoryAdminServiceLike {
  overview(): Promise<MemoryOverviewResponse>;
  users(query?: string): Promise<MemoryUserListResponse>;
  user(userKey: string): Promise<MemoryUserDetailResponse | null>;
  deleteFact(id: number): Promise<boolean>;
  deleteUser(userKey: string): Promise<MemoryDeleteUserResponse>;
  retrySegment(id: number): Promise<boolean>;
  consolidate(): Promise<MemoryConsolidationResult>;
}
