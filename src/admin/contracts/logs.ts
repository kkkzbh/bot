import { z } from 'zod';

export const adminLogsQuerySchema = z.object({
  cursor: z.string().trim().min(1).max(2_048).optional(),
  direction: z.enum(['older', 'newer']).default('newer'),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

