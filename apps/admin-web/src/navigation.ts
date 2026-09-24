import { Puzzle, Activity, AudioLines, BookOpen, Cable, MessageCircleMore, NotebookPen, ScrollText, SlidersHorizontal } from '@lucide/vue';

export const navigation = [
  { id: 'feature-plugins', path: '/qqbot-features', title: '功能插件', group: '日常管理', icon: Puzzle, description: '按功能管理插件。' },
  { id: 'natural-trigger', path: '/intelligence/natural-trigger', title: '自然触发', group: '对话体验', icon: MessageCircleMore, description: '设置小祥何时参与群聊。' },
  { id: 'presets', path: '/intelligence/context-presets', title: '上下文', group: '对话体验', icon: BookOpen, description: '整理角色设定与对话上下文。' },
  { id: 'summaries', path: '/intelligence/group-summaries', title: '群聊总结', group: '高级设置', icon: NotebookPen, description: '查看群聊记录的总结与更新。' },
  { id: 'tts', path: '/extensions/tts', title: '语音服务', group: '高级设置', icon: AudioLines, description: '管理语音服务，试听小祥的声音。' },
  { id: 'models', path: '/intelligence/models', title: '模型连接', group: '对话体验', icon: Cable, description: '管理模型连接和不同任务使用的模型。' },
  { id: 'operations', path: '/qqbot-operations', title: '运行状态', group: '日常管理', icon: Activity, description: '查看机器人与相关服务的运行情况。' },
  { id: 'runtime-settings', path: '/qqbot-settings', title: '部署参数', group: '高级设置', icon: SlidersHorizontal, description: '按功能调整机器人配置。' },
  { id: 'logs', path: '/runtime/logs', title: '服务日志', group: '高级设置', icon: ScrollText, description: '筛选运行记录，查看具体问题。' },
] as const;
export const navigationGroups = [...new Set(navigation.map(item => item.group))];
