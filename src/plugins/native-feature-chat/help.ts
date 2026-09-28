import { DynamicStructuredTool } from '@langchain/core/tools';
import type { Session } from 'koishi';
import { z } from 'zod';
import type { NativeFeatureCapability } from '../../types/native-feature-chat.js';

export const FEATURE_HELP_TOOL = 'qqbot_feature_help';
export const FEATURE_HELP_DESCRIPTION = '查询本 bot 支持的插件功能、准确命令、别名、参数、例子和使用条件。询问功能或命令疑似格式错误时可主动查询。无参数列出功能，featureId 查看插件说明，query 搜索功能或命令。只读帮助，不执行命令或查询业务账号。';

export const featureHelpSchema = z.object({
  featureId: z.string().trim().min(1).max(100).optional(),
  query: z.string().trim().min(1).max(200).optional(),
}).strict();

export class FeatureHelpRegistry {
  private readonly entries = new Map<string, NativeFeatureCapability>();

  register(entry: NativeFeatureCapability): () => void {
    if (!entry.id.trim() || !entry.title.trim() || !entry.description.trim()) {
      throw new Error('Feature knowledge requires id, title and description.');
    }
    if (this.entries.has(entry.id)) throw new Error(`Feature knowledge already registered: ${entry.id}`);
    this.entries.set(entry.id, entry);
    return () => { this.entries.delete(entry.id); };
  }

  isCommandRequest(session: Session): boolean {
    return [...this.entries.values()].some(entry => entry.matchesCommand(session));
  }

  turnReferences(session: Session): string[] {
    return [...this.entries.values()].flatMap(entry => {
      const reference = entry.turnReference?.(session);
      return reference ? [reference] : [];
    });
  }

  query(session: Session, input: z.infer<typeof featureHelpSchema>) {
    const query = input.query?.toLocaleLowerCase();
    const matches = [...this.entries.values()].filter(entry => !input.featureId || entry.id === input.featureId)
      .map(entry => ({
        featureId: entry.id, title: entry.title, description: entry.description,
        available: entry.availableIn(session), commands: entry.commands,
        reference: entry.buildReference(session),
      })).filter(entry => {
        if (!query) return true;
        const text = JSON.stringify(entry).toLocaleLowerCase();
        return query.split(/\s+/u).every(word => text.includes(word))
          || entry.commands.some(command => [command.declaration.split(' ')[0]!, ...command.aliases]
            .some(name => query.includes(name.toLocaleLowerCase())));
      });
    if (!matches.length) return { status: 'not_found' as const, features: [] };
    return {
      status: 'ok' as const,
      usage: '命令由用户发送；群聊需要 @机器人，私聊直接发送。available 表示当前会话范围是否启用。',
      features: input.featureId || input.query ? matches : matches.map(({ commands: _commands, reference: _reference, ...entry }) => entry),
    };
  }
}

export function createFeatureHelpTool(registry: FeatureHelpRegistry) {
  return new DynamicStructuredTool({
    name: FEATURE_HELP_TOOL,
    description: FEATURE_HELP_DESCRIPTION,
    schema: featureHelpSchema,
    func: async (input, _manager, config) => {
      const session = config?.configurable?.session as Session | undefined;
      if (!session?.userId) throw new Error('Feature help requires the calling session.');
      return JSON.stringify(registry.query(session, input));
    },
  });
}
