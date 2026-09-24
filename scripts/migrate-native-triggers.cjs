const { writeFileSync, readFileSync, renameSync, existsSync } = require('node:fs');

// One-time deployment operation. Invoke with the running Koishi context after
// retiring the automation plugin. Export the source rows and back up SQLite first.
function buildTriggerDefinition(job, conversation, tools, now = Date.now()) {
  if (!['active', 'paused'].includes(job.status)) throw new Error(`Task ${job.id} is not pending`);
  if (!conversation || conversation.id !== job.sourceConversationId || conversation.status !== 'active') {
    throw new Error(`Task ${job.id} has no active source conversation`);
  }
  if (!conversation.model || !conversation.preset) throw new Error(`Task ${job.id} source has no model or preset`);
  if (job.kind !== 'cron' && job.kind !== 'once') throw new Error(`Task ${job.id} has unsupported kind`);
  if (job.kind === 'once' && (!Number.isFinite(job.runAt) || job.runAt <= now)) {
    throw new Error(`Task ${job.id} is overdue; explicit reconciliation is required`);
  }
  if (job.kind === 'cron' && !job.cronExpr) throw new Error(`Task ${job.id} has no cron expression`);
  if (!job.creatorId || !job.botSelfId || !job.platform || !job.channelId || !job.goal?.trim()) {
    throw new Error(`Task ${job.id} has incomplete routing or goal`);
  }
  return {
    name: job.goal.slice(0, 80),
    enabled: false,
    condition: job.kind === 'cron'
      ? { type: 'cron', expression: job.cronExpr, timezone: job.timezone, misfire: 'skip' }
      : { type: 'once', at: new Date(job.runAt).toISOString() },
    execution: {
      model: { type: 'fixed', model: conversation.model },
      conversation: { type: 'existing', conversationId: conversation.id },
      preset: conversation.preset,
      prompt: `执行用户此前安排的定时任务：${job.goal}` +
        (job.mentionCreator ? `\n回复时提及创建者 <at id="${job.creatorId}"/>。` : ''),
      timeoutSeconds: 180,
      tools: tools.length ? { type: 'allow', names: tools } : { type: 'none' },
    },
    target: {
      bot: { platform: job.platform, selfId: job.botSelfId },
      principalId: job.creatorId,
      destination: job.scope === 'private'
        ? { type: 'direct', userId: job.creatorId }
        : { type: 'channel', channelId: job.channelId, guildId: job.guildId || undefined },
      delivery: job.scope === 'private' ? 'direct' : 'channel',
    },
  };
}

async function migrateNativeTriggers(ctx, { jobs, journalPath, apply = false }) {
  const { buildVirtualSession } = require('koishi-plugin-chatluna/utils/virtual_session');
  const service = ctx.chatluna_agent.trigger;
  const plans = [];
  for (const job of jobs) {
    const conversation = await ctx.chatluna.conversation.getConversation(job.sourceConversationId);
    const bot = ctx.bots.find(bot => bot.platform === job.platform && bot.selfId === job.botSelfId);
    if (!bot) throw new Error(`Task ${job.id} bot unavailable`);
    const session = await buildVirtualSession(bot, {
      platform: job.platform, selfId: job.botSelfId, userId: job.creatorId,
      channelId: job.channelId, guildId: job.guildId || undefined, isDirect: job.scope === 'private',
    }, { message: job.goal });
    await ctx.chatluna.conversation.resolveConversation(session, {
      mode: 'target', conversationId: conversation.id,
    });
    const product = await ctx.toolPolicy.resolveToolMask(session, 'automation', {
      conversationId: conversation.id, chatMode: conversation.chatMode,
    });
    const agent = ctx.chatluna_agent.permission.createMainToolMask(session);
    const calls = await ctx.chatluna_agent.permission.createToolCallMask(session, agent);
    const allowed = new Set(ctx.chatluna.platform.getFilteredTools(product));
    const callable = new Set(ctx.chatluna.platform.getFilteredTools(calls));
    const tools = ctx.chatluna.platform.getFilteredTools(agent).filter(name =>
      allowed.has(name) && callable.has(name) && name !== 'trigger' && !name.startsWith('qqbot_'));
    const definition = buildTriggerDefinition(job, conversation, tools);
    const actor = { key: `${job.platform}:${job.botSelfId}:${job.creatorId}`, userId: job.creatorId, authority: 0, session };
    plans.push({ job, definition, actor });
  }
  if (!apply) return plans.map(({ job, definition }) => ({ id: job.id, kind: job.kind, context: definition.execution.conversation.type, tools: definition.execution.tools }));
  if (!journalPath) throw new Error('A persistent migration journal is required');
  const journal = existsSync(journalPath) ? JSON.parse(readFileSync(journalPath, 'utf8')) : {};
  const save = () => {
    writeFileSync(`${journalPath}.pending`, JSON.stringify(journal, null, 2), { mode: 0o600 });
    renameSync(`${journalPath}.pending`, journalPath);
  };
  for (const { job, definition, actor } of plans) {
    if (journal[job.id]?.id) {
      await service.get(actor, journal[job.id].id);
      continue;
    }
    // Persist an intent before creation. An interrupted create must be audited,
    // never blindly retried: the native API does not accept an idempotency key.
    if (journal[job.id]) throw new Error(`Task ${job.id} has an unconfirmed creation; inspect native tasks before resuming`);
    journal[job.id] = { status: 'creating' }; save();
    const task = await service.create(actor, definition);
    journal[job.id] = { id: task.id, status: 'created' }; save();
  }
  for (const { job, actor } of plans) {
    await service.setEnabled(actor, journal[job.id].id, job.status === 'active');
    journal[job.id].status = 'complete'; save();
  }
  return journal;
}

module.exports = { buildTriggerDefinition, migrateNativeTriggers };
