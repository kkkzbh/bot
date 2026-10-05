import { Schema } from 'koishi';
import { requireVoiceOutputLanguage, type VoiceOutputLanguage } from '../../shared/voice/index.js';

export interface Config {
  inputEnabled?: boolean;
  outputEnabled?: boolean;
  asrBaseUrl?: string;
  asrApiKey?: string;
  ttsBaseUrl?: string;
  ttsApiKey?: string;
  inputMaxSeconds?: number;
  outputMaxWords?: number;
  outputMaxSeconds?: number;
  voiceOutputLanguage?: VoiceOutputLanguage;
  voiceStyle?: VoiceStyleSetting;
  transcribeTimeoutMs?: number;
  synthTimeoutMs?: number;
  replyInterruptCollectWindowMs?: number;
  replyInterruptMaxPendingInputs?: number;
}

export const Config: Schema<Config> = Schema.object({
  inputEnabled: Schema.boolean().default(false).description('是否启用 QQ 语音转文字。'),
  outputEnabled: Schema.boolean().default(false).description('是否启用 QQ 文本附带语音回复。'),
  asrBaseUrl: Schema.string().role('link').description('ASR HTTP 服务地址。'),
  asrApiKey: Schema.string().role('secret').description('ASR HTTP 服务鉴权 token。'),
  ttsBaseUrl: Schema.string().role('link').description('TTS HTTP 服务地址。'),
  ttsApiKey: Schema.string().role('secret').description('TTS HTTP 服务鉴权 token。'),
  inputMaxSeconds: Schema.natural().min(1).default(60).description('单条入站语音最大时长（秒）。'),
  outputMaxWords: Schema.natural().min(1).default(80).description('单个语音段最大词数。'),
  outputMaxSeconds: Schema.natural().min(1).default(45).description('单个语音段最大时长（秒）。'),
  voiceOutputLanguage: Schema.union([
    Schema.const('zh').description('中文'),
    Schema.const('ja').description('日语'),
    Schema.const('en').description('英语'),
    Schema.const('auto').description('自动'),
  ]).default('zh').description('语音回复的语言，同时决定模型写语音内容和 TTS 朗读所用的语言。'),
  voiceStyle: Schema.union([
    Schema.const('auto').description('按语气自动选择'),
    Schema.const('white').description('白祥'),
    Schema.const('black').description('黑祥'),
  ]).default('auto').description('语音回复使用的声线。'),
  transcribeTimeoutMs: Schema.natural().min(1).default(45000).role('time').description('ASR 请求超时（毫秒）。'),
  synthTimeoutMs: Schema.natural().min(1).default(300000).role('time').description('TTS 请求超时（毫秒）。'),
  replyInterruptCollectWindowMs: Schema.natural().min(1).default(400).role('time').description('回复中断聚合窗口（毫秒）。'),
  replyInterruptMaxPendingInputs: Schema.natural().min(1).default(8).description('回复中断最多暂存的新消息条数。'),
});

export interface RuntimeConfig {
  inputEnabled: boolean;
  outputEnabled: boolean;
  asrBaseUrl: string;
  asrApiKey: string;
  ttsBaseUrl: string;
  ttsApiKey: string;
  inputMaxSeconds: number;
  outputMaxWords: number;
  outputMaxSeconds: number;
  voiceOutputLanguage: VoiceOutputLanguage;
  voiceStyle: VoiceStyleSetting;
  transcribeTimeoutMs: number;
  synthTimeoutMs: number;
  replyInterruptCollectWindowMs: number;
  replyInterruptMaxPendingInputs: number;
}

declare module 'koishi' {
  interface Context {
    qqbotVoice: Readonly<RuntimeConfig>;
  }
}

export function normalizeBaseUrl(input?: string | null): string {
  return String(input ?? '').trim().replace(/\/+$/, '');
}

function requireConfigValue<T>(config: Config, key: keyof Config): NonNullable<T> {
  const value = config[key] as T | null | undefined;
  if (value == null) {
    throw new Error(`QQ 语音配置缺失：${String(key)}。`);
  }
  return value as NonNullable<T>;
}

function requireBooleanConfig(config: Config, key: keyof Config): boolean {
  const value = requireConfigValue<unknown>(config, key);
  if (typeof value !== 'boolean') {
    throw new Error(`QQ 语音配置 ${String(key)} 必须是 boolean。`);
  }
  return value;
}

const VOICE_STYLE_SETTINGS = ['auto', 'white', 'black'] as const;
type VoiceStyleSetting = (typeof VOICE_STYLE_SETTINGS)[number];

function requireVoiceStyleSetting(value: string): VoiceStyleSetting {
  if ((VOICE_STYLE_SETTINGS as readonly string[]).includes(value)) return value as VoiceStyleSetting;
  throw new Error(`QQ voice style must be one of ${VOICE_STYLE_SETTINGS.join(', ')}, got ${value}.`);
}

export function requireStringConfig(config: Config, key: keyof Config): string {
  return String(requireConfigValue<unknown>(config, key)).trim();
}

export function requireNaturalConfig(config: Config, key: keyof Config): number {
  const value = Number(requireConfigValue<unknown>(config, key));
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`QQ 语音配置 ${String(key)} 必须是正整数。`);
  }
  return Math.floor(value);
}

export function toRuntimeConfig(config: Config): RuntimeConfig {
  return {
    inputEnabled: requireBooleanConfig(config, 'inputEnabled'),
    outputEnabled: requireBooleanConfig(config, 'outputEnabled'),
    asrBaseUrl: normalizeBaseUrl(requireStringConfig(config, 'asrBaseUrl')),
    asrApiKey: requireStringConfig(config, 'asrApiKey'),
    ttsBaseUrl: normalizeBaseUrl(requireStringConfig(config, 'ttsBaseUrl')),
    ttsApiKey: requireStringConfig(config, 'ttsApiKey'),
    inputMaxSeconds: requireNaturalConfig(config, 'inputMaxSeconds'),
    outputMaxWords: requireNaturalConfig(config, 'outputMaxWords'),
    outputMaxSeconds: requireNaturalConfig(config, 'outputMaxSeconds'),
    voiceOutputLanguage: requireVoiceOutputLanguage(requireStringConfig(config, 'voiceOutputLanguage')),
    voiceStyle: requireVoiceStyleSetting(config.voiceStyle ?? 'auto'),
    transcribeTimeoutMs: requireNaturalConfig(config, 'transcribeTimeoutMs'),
    synthTimeoutMs: requireNaturalConfig(config, 'synthTimeoutMs'),
    replyInterruptCollectWindowMs: requireNaturalConfig(config, 'replyInterruptCollectWindowMs'),
    replyInterruptMaxPendingInputs: requireNaturalConfig(config, 'replyInterruptMaxPendingInputs'),
  };
}

export function createVoiceRuntimeConfig(config: Config): RuntimeConfig {
  return toRuntimeConfig(config);
}

export function assertVoiceRuntimeConfig(runtime: RuntimeConfig): void {
  for (const key of ['asrBaseUrl', 'ttsBaseUrl'] as const) {
    if (!runtime[key]) continue;
    let url: URL;
    try { url = new URL(runtime[key]); } catch {
      throw new Error(`QQ voice ${key} must be an absolute HTTP(S) URL.`);
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new Error(`QQ voice ${key} must be an HTTP(S) base URL without credentials, query or fragment.`);
    }
  }
  if (runtime.inputEnabled && !runtime.asrBaseUrl) {
    throw new Error('QQ voice input is enabled but QQ_VOICE_ASR_BASE_URL is empty.');
  }

  if (!runtime.outputEnabled) {
    return;
  }

  if (!runtime.ttsBaseUrl) {
    throw new Error('QQ voice output is enabled but QQ_VOICE_TTS_BASE_URL is empty.');
  }

  if (!runtime.ttsApiKey.trim()) {
    throw new Error('QQ voice output is enabled but QQ_VOICE_TTS_API_KEY is empty.');
  }
}
