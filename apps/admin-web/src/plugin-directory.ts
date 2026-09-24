export interface PluginEntry { name: string; id: string; enabled: boolean }
/** Read plugin identities only; credential-bearing configuration stays in the native store. */
export function listConfiguredPlugins(plugins: Record<string, unknown>, parentEnabled = true): PluginEntry[] {
  return Object.entries(plugins).flatMap(([key, value]) => {
    if (key.startsWith('$')) return [];
    const enabled = parentEnabled && !key.startsWith('~');
    const identity = key.replace(/^~/, '');
    const separator = identity.indexOf(':');
    const name = separator < 0 ? identity : identity.slice(0, separator);
    const id = separator < 0 ? '' : identity.slice(separator + 1);
    if (name === 'group') return listConfiguredPlugins(value as Record<string, unknown>, enabled);
    return [{ name, id, enabled }];
  });
}
export const featurePlugins = [
  { name: '@qqbot/hbu-jw', title: '教务系统', group: '校园服务', description: '成绩、课表、考试与教务账号', settings: '生效群、直接触发、自动登录与登录态保活' },
  { name: '@qqbot/chaoxing', title: '学习通', group: '校园服务', description: '课程、作业、考试与学习任务', settings: '生效群、直接触发、任务同步与截止提醒' },
  { name: '@qqbot/hbu-second-class', title: '第二课堂', group: '校园服务', description: '二课活动与签到', settings: '生效群与直接触发' },
  { name: '@qqbot/zyh', title: '志愿汇', group: '校园服务', description: '志愿活动与服务记录', settings: '生效群与直接触发' },
  { name: '@qqbot/campus-auth-core', title: '校园账号绑定', group: '校园服务', description: '校园服务共用的账号绑定入口', settings: '绑定地址、链接有效期与验证次数' },
  { name: '@qqbot/genshin', title: '原神', group: '其他功能', description: '米游社、签到与游戏查询', settings: '生效群、直接触发、自动签到与时区' },
  { name: '@qqbot/oj-tools', title: '编程竞赛', group: '其他功能', description: '在线评测与竞赛查询', settings: '查询缓存、请求间隔与图表尺寸' },
  { name: '@qqbot/anti-recall', title: '防撤回', group: '群聊与工具', description: '群消息撤回处理', settings: '功能开关与生效群' },
  { name: '@qqbot/reply', title: '语音与回复', group: '群聊与工具', description: '语音输入、语音回复与回复中断', settings: '输入输出开关、语言、长度与语音服务' },
  { name: '@qqbot/realtime-message', title: '群聊消息上下文', group: '群聊与工具', description: '将近期群聊消息加入对话', settings: '上下文容量' },
  { name: '@qqbot/web-run', title: '联网搜索', group: '群聊与工具', description: '网页搜索与读取', settings: '搜索开关、提供方、请求与内容限制' },
  { name: '@qqbot/attachment', title: '附件读取', group: '群聊与工具', description: '文件、图片与语音附件', settings: '文件数量、内容长度与语音识别' },
  { name: '@qqbot/sticker', title: '表情包', group: '群聊与工具', description: '对话表情素材', settings: '素材目录' },
  { name: '@qqbot/group-summary', title: '群聊总结', group: '群聊与工具', description: '群聊记录汇总', settings: '插件启用后可使用群聊总结管理页' },
];
