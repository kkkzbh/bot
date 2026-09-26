import { z } from 'zod';

const toolRouteProfileSchema = z.enum(['agent', 'automation']);
const toolScopeKindSchema = z.enum([
  'global_default',
  'private_default',
  'private_conversation',
  'group',
]);
export const agentToolPolicyPutSchema = z.object({
  overrides: z.array(z.object({
    toolName: z.string().trim().min(1).max(256),
    routeProfile: toolRouteProfileSchema,
    scopeKind: toolScopeKindSchema,
    scopeId: z.string().trim().min(1).max(512),
    enabled: z.boolean(),
  }).strict()).max(4096),
}).strict();
export type AgentToolPolicyPut = z.infer<typeof agentToolPolicyPutSchema>;
