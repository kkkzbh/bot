import { Activity, BookOpen, Brain, Cable, FlaskConical, House, type LucideIcon } from '@lucide/vue';

export const homePath = '/qqbot';

/** Console extension pages. */
export const navigation = [
  { id: 'overview', path: homePath, title: '首页', icon: House },
  { id: 'operations', path: '/qqbot-operations', title: '运维', icon: Activity },
  { id: 'presets', path: '/persona', title: '人设', icon: BookOpen },
  { id: 'models', path: '/intelligence/models', title: '模型', icon: Cable },
  { id: 'memory', path: '/intelligence/memory', title: '记忆', icon: Brain },
] as const;
export type NavigationId = typeof navigation[number]['id'];

/** Sidebar layout covering both extension pages and native Koishi pages. */
export const navigationGroups: { name: string; pages: string[] }[] = [
  { name: '', pages: ['qqbot-overview', 'qqbot-operations', 'logs', 'sandbox'] },
  { name: '配置', pages: ['config', 'qqbot-presets', 'qqbot-models', 'qqbot-memory', 'chatluna-agent'] },
];
/** Native pages renamed to the console's vocabulary. */
export const nativePageNames: Record<string, string> = { config: '插件', 'chatluna-agent': 'Agent', logs: '日志', sandbox: '沙盒', settings: '偏好设置' };
/** Native pages whose own icons do not match the console's line icons. */
export const nativePageIcons: Record<string, LucideIcon> = { sandbox: FlaskConical };
/** Native pages replaced by console pages. */
export const hiddenPages = new Set(['home']);
