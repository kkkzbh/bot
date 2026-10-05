import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
const { buildTriggerDefinition } = createRequire(import.meta.url)('../../../../scripts/deploy/migrations/migrate-native-triggers.cjs');

const conversation = { id: 'source', status: 'active', preset: 'sakiko', model: 'provider/model' };
const job = {
  id: 9, status: 'active', kind: 'cron', cronExpr: '0 23 * * *', timezone: 'Asia/Shanghai',
  creatorId: 'u1', botSelfId: 'b1', platform: 'onebot', scope: 'group',
  channelId: 'g1', guildId: 'g1', sourceConversationId: 'source', goal: '提醒睡觉', mentionCreator: 1,
};

describe('native trigger migration contract', () => {
  it('preserves source context, persona, creator, destination and schedule while staging disabled', () => {
    const task = buildTriggerDefinition(job, conversation, ['bash']);
    expect(task.enabled).toBe(false);
    expect(task.condition).toEqual({ type: 'cron', expression: '0 23 * * *', timezone: 'Asia/Shanghai', misfire: 'skip' });
    expect(task.execution).toMatchObject({ model: { type: 'fixed', model: 'provider/model' }, conversation: { type: 'existing', conversationId: 'source' }, preset: 'sakiko', tools: { type: 'allow', names: ['bash'] } });
    expect(task.execution.prompt).toContain('提醒睡觉');
    expect(task.execution.prompt).toContain('<at id="u1"/>');
    expect(task.target).toEqual({ bot: { platform: 'onebot', selfId: 'b1' }, principalId: 'u1', destination: { type: 'channel', channelId: 'g1', guildId: 'g1' }, delivery: 'channel' });
  });
  it('preserves private delivery and once timestamp', () => {
    const task = buildTriggerDefinition({ ...job, scope: 'private', kind: 'once', runAt: 2000 }, conversation, [], 1000);
    expect(task.condition).toEqual({ type: 'once', at: '1970-01-01T00:00:02.000Z' });
    expect(task.target.destination).toEqual({ type: 'direct', userId: 'u1' });
    expect(task.target.delivery).toBe('direct');
    expect(task.execution.tools).toEqual({ type: 'none' });
  });
  it('rejects missing or archived source contexts instead of allocating a new context', () => {
    for (const source of [null, { ...conversation, id: 'other' }, { ...conversation, status: 'archived' }]) {
      expect(() => buildTriggerDefinition(job, source, [])).toThrow('active source conversation');
    }
  });
  it('requires explicit reconciliation of overdue once tasks', () => {
    expect(() => buildTriggerDefinition({ ...job, kind: 'once', runAt: 1000 }, conversation, [], 2000)).toThrow('overdue');
  });
});
