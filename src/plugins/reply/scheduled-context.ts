import { SystemMessage } from '@langchain/core/messages';
import type { ChatLunaService } from 'koishi-plugin-chatluna/services/chat';

/** Supply current routing to the native tool without owning task execution. */
export function registerScheduledContext(service: ChatLunaService): () => void {
  return service.contextManager.pipeline('after_system_prompts', async (runtime, next) => {
    const { session, agentContext } = runtime.configurable ?? {};
    if (!session || session.platform !== 'onebot' || !agentContext?.conversationId) return next();
    if (!agentContext.toolMask || !service.platform.getFilteredTools(agentContext.toolMask).includes('trigger')) return next();
    const conversation = await service.conversation.getConversation(agentContext.conversationId);
    const defaults = {
      execution: {
        model: { type: 'fixed', model: conversation.model },
        conversation: { type: 'existing', conversationId: conversation.id },
        preset: conversation.preset,
        timeoutSeconds: 180,
        tools: { type: 'none' },
      },
      target: {
        bot: { platform: session.platform, selfId: session.selfId },
        principalId: session.userId,
        destination: session.isDirect
          ? { type: 'direct', userId: session.userId }
          : { type: 'channel', channelId: session.channelId, guildId: session.guildId },
        delivery: session.isDirect ? 'direct' : 'channel',
      },
    };
    const message = new SystemMessage(
      `Scheduled tasks continue this conversation, using its history and writing results back here. ` +
      `For trigger create/update, use execution.conversation and target below; do not create a fresh or task conversation. ` +
      `Use Asia/Shanghai for local times; the current instant is ${new Date().toISOString()}. ` +
      `Add execution.prompt describing the user's task. For tasks needing tools, replace tools with an explicit allow list of necessary native/business tools; use file_publish for files. ` +
      `QQ reply transport tools are only for interactive replies. Use misfire=skip for recurring reminders. ` +
      `Only confirm creation after the trigger tool succeeds. Defaults: ${JSON.stringify(defaults)}`,
    );
    runtime.result.push(message);
    runtime.usedTokens += await runtime.tokenCounter(message.content as string);
    return next();
  }, 20);
}
