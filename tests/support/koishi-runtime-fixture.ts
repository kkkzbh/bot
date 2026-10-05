import { createRequire } from 'node:module';
import { vi } from 'vitest';

// Select the CommonJS entry loaded by production plugins.
vi.mock('koishi', async () => createRequire(import.meta.url)('koishi'));
