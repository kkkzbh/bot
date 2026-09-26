import { buildStructuredReplyJsonSchema } from './structured-reply-schema.js';
import {
  buildVoiceOutputLanguageContractLines,
  normalizeVoiceOutputLanguage,
  type VoiceOutputLanguage,
} from '../voice/language.js';
import { QQBOT_SUBMIT_REPLY_TOOL_NAME } from '../internal-tool-names.js';

export type ReplyOutputRequestMode = 'chat_completions' | 'responses';
export type ReplyOutputProtocol = 'native_chat_json_schema' | 'native_responses_json_schema' | 'chat_reply_v1';

export interface ReplyOutputContract {
  name: string;
  protocol: ReplyOutputProtocol;
  requestMode: ReplyOutputRequestMode;
  schema: Record<string, unknown> | null;
  instruction: string | null;
  overrideRequestParams: Record<string, unknown> | null;
  terminalTool: string | null;
}

export function buildReplyOutputContractAdditionalKwargs(
  contract: ReplyOutputContract,
  options: {
    overrideRequestParams?: Record<string, unknown> | null;
  } = {},
): Record<string, unknown> {
  return {
    qqbot_final_response_contract: contract,
    ...(contract.schema ? { qqbot_final_response_schema: contract.schema } : {}),
    ...(contract.instruction ? { qqbot_final_response_instruction: contract.instruction } : {}),
    ...(options.overrideRequestParams ? { overrideRequestParams: options.overrideRequestParams } : {}),
  };
}

export interface ReplyOutputLanguageOptions {
  voiceOutputLanguage?: VoiceOutputLanguage;
  canVoice?: boolean;
  canMeme?: boolean;
  stickerIntentHints?: readonly string[];
}

export function buildReplySemanticContractLines(options: ReplyOutputLanguageOptions = {}): string[] {
  const voiceOutputLanguage = normalizeVoiceOutputLanguage(options.voiceOutputLanguage);
  const lines = [
    '结构化回复语义规则：',
    '- 日常聊天用 `message`，说到位就停。像在手机上打字那样，话说到一半补一句、语气一转或追加一个反应时，可以分成两三条连发；不为凑条数而拆分或补话。',
    '- 不要为了显得热情而重复结论、追加总结，或习惯性地用问题收尾。',
    '- 标点像在手机上打字：消息末尾不加句号，句子中间的停顿多用空格代替逗号，疑问可以保留问号。例如写“还在改旋律 有点困了”，而不是“还在改旋律，有点困了。”',
    '- 日常聊天按条发送：每个 `message` 写一行，分开说就提交多条 `message`；`message` 中的每个非空行都会单独发送。需要保留换行的整块内容使用 `structured_block`。每轮最多发送四项，包含语音、图片和表情包。',
    '- 需要 @ 群成员时，直接在 `message.content` 里写 `@群名片 `、`@昵称 ` 或 `@QQ号 `，注意 @ 目标后必须有空格。',
    '- 只有需要呼叫当前未参与该群聊天的人时才 @；即使是在回应当前说话人，也不要默认 @。',
    '- 搜索结果、步骤、代码、引用等需要成块呈现的内容用 `structured_block`，保留必要的换行和来源。QQ 不显示 Markdown，所以不用表格、标题和加粗；需要对比时每项写成一行短句，例如“电钢：便宜 占地小 能戴耳机”。',
    '- 对比、推荐、怎么选这类问题，像懂行的朋友那样回答：先给结论，再给两三条最要紧的理由；对方想知道更多时再展开。',
    '- 工具没拿到预期信息时，说清楚哪件事没查到并继续使用可行的方法；面向用户用日常语言，避免“来源失败”“响应异常”“获取失败”等系统词。',
    '- 只有工具为本轮答案返回了图片 `assetRef` 时才使用 `image`，并填写该 `assetRef` 与简短 `alt`。',
    '- 如果工具结果里带有 `image.assetRef`，且该图片就是当前答案的一部分，最终回复必须包含对应 `image` 消息，不能只复述文字摘要。',
    '- 不要输出 `[CQ:at]`、`<at ...>` 或任何平台控制标签。',
    '- `result.decision=no_reply` 表示本轮不发送消息；`result.decision=reply` 必须至少给出一项实际内容。',
  ];

  lines.splice(-2, 0, options.canMeme === true
    ? '- 表情包可以承担一句简短反应，也可以给文字补一点语气。日常平缓、轻松或温暖的聊天里，遇到贴切的图就自然用一张；意思已经表达清楚时，文字无需再解释图片。结合近期聊天选择，不必每次发送，认真讨论时保持分寸。使用时在 `meme_message.content` 写简短表情意图，不使用时填 null。'
    : '- 当前不允许表情包，`meme_message` 必须填写 null。');
  if (options.canMeme === true && options.stickerIntentHints?.length) {
    lines.splice(-2, 0, `- 可用表情意图：${options.stickerIntentHints.join('、')}。选择贴切的即可。`);
  }

  lines.splice(-2, 0,
    '- 以“（语音）”开头的消息是对方发来的语音转写，可能有同音错字，按说话人的本意理解。',
  );

  if (options.canVoice === true) {
    lines.splice(-2, 0,
      '- 本轮可以发一条 `voice`。像真人用手机那样按人设和当下气氛决定要不要开口，不必每轮都用，也不必刻意回避。',
      '- 链接、代码、列表、事实说明和需要回看的内容保留为文字。',
      '- `voice.content` 写成口语，一两句、十来秒内说完；不写表情符号、括号动作、@ 和网址。',
      ...buildVoiceOutputLanguageContractLines(voiceOutputLanguage),
    );
  }

  return lines;
}

export function buildNativeJsonOutputContractLines(_options: ReplyOutputLanguageOptions = {}): string[] {
  return [
    '输出格式规则：',
    '- 最终只返回符合请求所附 StructuredReplyEnvelope JSON Schema 的 object。',
    '- `result.messages` 保留文字、结构块和图片的发送顺序；语音与表情包使用各自的单项字段。',
    '- 不要包裹 markdown fence，也不要在 object 前后输出解释文字。',
  ];
}

export function buildChatReplyV1OutputContractLines(options: ReplyOutputLanguageOptions = {}): string[] {
  return [
    '最终回复提交规则：',
    `- 需要整块多行文字、语音、表情包、图片或保持沉默时，调用 \`${QQBOT_SUBMIT_REPLY_TOOL_NAME}\` 提交最终回复。`,
    '- 普通文字回复可以直接输出正文，每个非空行单独发送成一条 QQ 消息；也可以通过工具按顺序提交多个 message。不要手写内部协议。',
    '- 上述 result、messages、voice_message、meme_message 等字段仅用于工具调用参数，不能作为聊天正文输出。',
    '- `result.decision=reply` 时，用 `result.messages` 按发送顺序提交文字、结构块和工具产生的图片。',
    '- 普通聊天用单行 `message`，多条聊天按顺序填写；需要保持完整的多行文字、列表、代码或引用用 `structured_block`。',
    '- `result.decision=no_reply` 时，`messages`、`voice_message`、`meme_message` 都填写 null。',
    ...(options.canVoice === true
      ? ['- 当前允许 `voice_message`，每轮最多一个；填写要朗读的简短话语。']
      : ['- 当前不允许语音，`voice_message` 必须填写 null。']),
  ];
}

export function buildChatReplyV1FinalInstruction(options: ReplyOutputLanguageOptions = {}): string {
  return [
    `需要结构化发送时，调用 \`${QQBOT_SUBMIT_REPLY_TOOL_NAME}\` 提交最终回复。`,
    '普通文字可以直接输出，每个非空行会单独发送成一条 QQ 消息。需要保持完整的多行内容通过工具提交 structured_block；语音、表情包、图片和不回复决定也通过工具提交，不要手写 JSON 或内部协议。',
    ...(options.canVoice === true
      ? ['当前允许 voice_message。']
      : ['当前不允许 voice_message，必须填 null。']),
    ...(options.canVoice === true
      ? buildVoiceOutputLanguageContractLines(normalizeVoiceOutputLanguage(options.voiceOutputLanguage))
      : []),
  ].join('\n');
}

export function buildReplyOutputInstruction(
  protocol: ReplyOutputProtocol,
  options: ReplyOutputLanguageOptions = {},
): string | null {
  if (protocol !== 'chat_reply_v1') return null;

  return buildChatReplyV1FinalInstruction(options);
}

export function createReplyOutputContract(args: {
  requestMode: ReplyOutputRequestMode;
  protocol: ReplyOutputProtocol;
  overrideRequestParams: Record<string, unknown> | null;
  name?: string;
  canVoice?: boolean;
  canMeme?: boolean;
  stickerIntentHints?: readonly string[];
  voiceOutputLanguage?: VoiceOutputLanguage;
}): ReplyOutputContract {
  const schema = args.protocol === 'chat_reply_v1'
    ? null
    : buildStructuredReplyJsonSchema({
      canVoice: args.canVoice,
      canMeme: args.canMeme,
      stickerIntentHints: args.stickerIntentHints,
      voiceOutputLanguage: args.voiceOutputLanguage,
    });

  return {
    name: args.name ?? 'qqbot_structured_reply_v1',
    protocol: args.protocol,
    requestMode: args.requestMode,
    schema,
    instruction: buildReplyOutputInstruction(args.protocol, {
      voiceOutputLanguage: args.voiceOutputLanguage,
      canVoice: args.canVoice,
      canMeme: args.canMeme,
      stickerIntentHints: args.stickerIntentHints,
    }),
    overrideRequestParams: args.overrideRequestParams,
    terminalTool: args.protocol === 'chat_reply_v1'
      ? QQBOT_SUBMIT_REPLY_TOOL_NAME
      : null,
  };
}
