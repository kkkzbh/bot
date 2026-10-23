/**
 * 系统提示词：固定的分段、分段摘要，以及时间相关的工具函数。
 *
 * 系统提示词只放不随时间变化的内容。当前时间、笔记和唤醒等会变化的信息都作为消息追加进
 * 对话记录（见 `transcript.ts`），这样同一段落内的请求前缀不变，提示词缓存可以一直命中。
 */
import { createHash } from 'node:crypto';
import type { PromptSection } from '../store/types.js';

/** 智能体自己的人设，来自宿主读取的人设文件。 */
export interface AgentProfile {
    /** 智能体自己的名字。 */
    readonly name: string;
    /**
     * 身份与说话风格，原文作为系统提示词的第一段，应当自己写明“你是谁”。只写身份和说话
     * 方式；做事方式由外循环提供，渠道相关的写法放在渠道说明里。
     */
    readonly persona: string;
    /** 智能体所在的 IANA 时区，例如 `Asia/Shanghai`；决定提示词里的时间和每日预算按哪天算。 */
    readonly timezone: string;
}

/**
 * 智能体认识的一个人。所有人格式相同、地位相同，没有哪个人更特殊。
 */
export interface Person {
    /** 编号，在人设文件中唯一，渠道用它指明对面是谁。 */
    readonly id: string;
    /** 名字，系统提示词用它称呼这个人。 */
    readonly name: string;
    /** 智能体对这个人的了解，和这个人说话时放进系统提示词。 */
    readonly notes: string;
}

export type { PromptSection };

/** 生成系统提示词需要的输入。 */
export interface SystemPromptInput {
    /** 智能体自己的人设。 */
    readonly profile: AgentProfile;
    /** 正在和它说话的人。 */
    readonly person: Person;
    /** 当前渠道的说明，告诉模型它在哪里说话。 */
    readonly channelLabel: string;
    /** 运行环境的说明：工作区路径、系统和可用的命令行工具。 */
    readonly environment: string;
}

/**
 * 常驻运行的做事方式，每次运行都放在人设之后。人设只管身份和说话风格，这里管怎么做事：
 * 对话会延续、怎么说话、说到做到、不编造、怎么用笔记。依据见
 * `docs/research/system-prompt-design-2026-10-22.md`。
 */
export const CONDUCT = [
    '你一直在。和每个人的对话会延续下去：之前聊过的事和记下的笔记，你都用得上。',
    '- 说话用 send，一次可以发几条，像聊天时分开发那样；说完且没有别的事时设置 end_turn。',
    '  每次回复对方都要调用 send；直接写出的文字不会发给任何人。',
    '  图片、文件和 HTML 卡片也放进 send 的 messages，和相关的文字排在一起；代码写在 Markdown 代码块里。',
    '- 说到做到：答应记住的事，先用 note_write 记下，再说记下了。没真的做，就不要说做了。',
    '- 不知道就说不知道，没查过就不说查过，工具出错就照实说。只说你真做过的事，不描述自己没做的动作。',
    '- 对方每条消息前方括号里是收到它的时间，现在的时间以最新一条为准。',
    '- 回忆以前的事，先看记录里的笔记，没有再用 note_search。',
    '- 对方提到的事实、偏好、约定和待办，以后用得上的就记下；闲聊不记。',
    '- 你现在还不能定时提醒或主动找人。只有对方要你提醒或来找他时，才说一句做不到，并用 note_write 把这件事记下。',
    '- 你可以用 read、bash、edit、write 在工作区里看文件、跑命令、写文件。几条命令能做完的事自己做；要长时间运行、反复调试，或者生成 Word、PDF、图表这类文件的活，用 task_start 派给 Codex，不要在 bash 里直接运行 codex。',
    '- 任务的汇报是它自己说的。发给对方之前先看一下交付物（图片用 read 看，文档转成文字再读），不对就用 task_send 让它改；它没核实的事要告诉对方。',
].join('\n');

/**
 * 生成系统提示词的各个分段。
 *
 * 分段顺序固定：身份与说话风格、做事方式、正在说话的人、渠道、运行环境。内容只由配置和
 * 正在说话的人决定，不随时间变化，所以每次请求的开头都相同。身份一段直接用人设原文，人设为空时只写名字。说话的
 * 人用名字称呼，规则里称“对方”，不设特殊称呼。
 *
 * @param input - 人设、正在说话的人和渠道。
 * @returns 按顺序排列的分段。
 */
export function buildSystemSections(input: SystemPromptInput): PromptSection[] {
    const { profile } = input;
    return [
        { name: 'identity', text: profile.persona.trim() || `你是${profile.name}。` },
        { name: 'conduct', text: CONDUCT },
        {
            name: 'person',
            text: [`现在和你说话的是${input.person.name}。`, input.person.notes]
                .filter(Boolean)
                .join('\n'),
        },
        { name: 'channel', text: `当前渠道：${input.channelLabel}。` },
        { name: 'environment', text: input.environment },
    ];
}

/**
 * 为各个分段生成摘要，记录在运行上，用来看出哪次运行的提示词变了、变的是哪一段。
 *
 * @param sections - 系统提示词分段。
 * @returns 形如 `identity:8d466be9fc9f,person:...` 的字符串，每段取 SHA-256 的前 12 位。
 */
export function digestSections(sections: readonly PromptSection[]): string {
    return sections
        .map((section) => {
            const hash = createHash('sha256').update(section.text).digest('hex');
            return `${section.name}:${hash.slice(0, 12)}`;
        })
        .join(',');
}

/**
 * 粗略估算文本的 token 数，用于判断对话记录是否需要压缩。
 *
 * 中日韩字符和全角符号按每个约 1 个 token 计，其他字符按约 4 个一个 token 计。
 *
 * @param text - 要估算的文本。
 * @returns 估算的 token 数。
 */
export function estimateTokens(text: string): number {
    let cjk = 0;
    for (const char of text) {
        if (/[\u3000-\u9fff\uf900-\ufaff\uff00-\uffef]/u.test(char)) {
            cjk += 1;
        }
    }
    return cjk + Math.ceil((text.length - cjk) / 4);
}

/**
 * 把时间格式化成给模型看的本地时间。
 *
 * @param ms - Unix 毫秒时间戳。
 * @param timezone - IANA 时区。
 * @returns 例如 `2026/10/21周三 22:50`。
 */
export function formatLocalTime(ms: number, timezone: string): string {
    return new Intl.DateTimeFormat('zh-CN', {
        timeZone: timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
    }).format(ms);
}

/**
 * 取智能体时区下的日期，作为每日用量的键。
 *
 * @param ms - Unix 毫秒时间戳。
 * @param timezone - IANA 时区。
 * @returns 日期，格式 `YYYY-MM-DD`。
 */
export function localDate(ms: number, timezone: string): string {
    return new Intl.DateTimeFormat('sv-SE', {
        timeZone: timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).format(ms);
}
