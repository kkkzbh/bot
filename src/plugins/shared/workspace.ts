import type { Context } from 'koishi';
import type { ChatLunaToolRunnable } from 'koishi-plugin-chatluna/llm-core/platform/types';

interface WorkspaceComputer {
  getToolSession(config: ChatLunaToolRunnable): Promise<{ readonly cwd: string; writeFile(path: string, content: Uint8Array): Promise<unknown> }>;
  publishFile(paths: string[], config: ChatLunaToolRunnable): Promise<Array<{ url: string; name: string }>>;
}
export function requireWorkspaceComputer(ctx: Context): WorkspaceComputer {
  const computer = (ctx as Context & { chatluna_agent?: { computer?: WorkspaceComputer } }).chatluna_agent?.computer;
  if (!computer) throw new Error('The conversation workspace is unavailable.');
  return computer;
}

