import { Context, Schema } from 'koishi';
import { NaturalTriggerConfigService } from './service.js';
import type { NaturalTriggerConfig } from './types.js';

export * from './service.js';
export * from './types.js';

export const name = 'natural-trigger-config';
export type Config = NaturalTriggerConfig;
const toggle = (description: string, value = false) => Schema.boolean().default(value).description(description);
export const Config: Schema<Partial<Config>, Config> = Schema.object({
  enabled: toggle('允许机器人主动参与群聊。'),
  allowedGroupIds: Schema.array(Schema.string().min(1).max(64).pattern(/^[^:\s,]+$/)).max(500).default([]).description('允许自然触发的群号。'),
  voiceAdmission: Schema.object({ enabled: toggle('允许未明确提及机器人的群语音进入自然触发判断。') }).description('语音输入'),
  mechanisms: Schema.object({
    quote: Schema.object({ enabled: toggle('回复机器人消息时触发。', true) }).description('引用回复'),
    alias: Schema.object({
      enabled: toggle('提及别名时触发。'),
      aliases: Schema.array(Schema.string().min(1).max(80)).max(100).default([]).description('机器人别名，不区分大小写且不可重复。'),
    }).description('别名'),
    heuristic: Schema.object({ enabled: toggle('像在向机器人提问时参与。') }).description('语言规则'),
    focus: Schema.object({
      enabled: toggle('继续关注最近和机器人互动过的群友。'),
      windowMs: Schema.natural().max(86400000).default(300000).role('time').description('关注时长。'),
    }).description('会话焦点'),
    activity: Schema.object({
      enabled: toggle('群聊活跃时主动参与。'),
      lowerLimit: Schema.number().min(0).max(1).step(0.01).default(0.6).description('活跃度初始阈值，越高越克制。'),
      upperLimit: Schema.number().min(0).max(1).step(0.01).default(0.9).description('活跃度阈值上限；每次发言后阈值上调，群安静十分钟后复位。'),
    }).description('活跃度'),
    random: Schema.object({
      enabled: toggle('随机参与未被明确提及的消息。'),
      probability: Schema.number().min(0).max(1).default(0.05).description('触发概率，0 到 1。'),
    }).description('随机参与'),
  }).description('触发方式'),
  pacing: Schema.object({
    minReplyIntervalMs: Schema.natural().max(3600000).default(2000).role('time').description('同一群的最短回复间隔。'),
    debounceMs: Schema.natural().max(60000).default(4000).role('time').description('非明确触发时，等待群聊停顿多久再回复。'),
    maxDebounceMs: Schema.natural().max(300000).default(15000).role('time').description('持续有人说话时的最长等待。'),
    cooldownMs: Schema.natural().max(86400000).default(90000).role('time').description('活跃度和随机参与在机器人发言后的冷却时长。'),
    maxPerHour: Schema.natural().max(1000).default(12).description('每群每小时非明确触发的回复上限。'),
  }).description('回复节奏'),
  antiSpam: Schema.object({
    enabled: toggle('启用防刷屏。', true),
    windowMs: Schema.natural().min(1).max(3600000).default(10000).role('time').description('统计窗口。'),
    threshold: Schema.natural().min(1).max(10000).default(10).description('窗口内消息阈值。'),
    muteMs: Schema.natural().max(86400000).default(180000).role('time').description('触发防刷屏后的忽略时长。'),
  }).description('防刷屏'),
});

declare module 'koishi' {
  interface Context { naturalTriggerConfig: NaturalTriggerConfigService; }
}

export function apply(ctx: Context, config: Config): void {
  const service = new NaturalTriggerConfigService(config);
  ctx.provide('naturalTriggerConfig');
  ctx.set('naturalTriggerConfig', service);
}
