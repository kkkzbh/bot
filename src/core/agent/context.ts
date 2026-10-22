/**
 * 组装每次运行交给模型的上下文：系统提示词分段、对话历史，以及时间相关的工具函数。
 */
import { createHash } from 'node:crypto';
import type { ModelMessage } from '../model.js';
import type { ConversationItem, HistoryRef, NoteRecord, PromptSection } from '../store/types.js';

/** 智能体自己的人设，来自宿主读取的人设文件。 */
export interface AgentProfile {
    /** 智能体自己的名字。 */
    readonly name: string;
    /** 智能体是谁、怎么说话。 */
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
    /** 放进提示词的近期笔记。 */
    readonly notes: readonly NoteRecord[];
    /** 本次运行的开始时间。 */
    readonly now: number;
}

/**
 * 生成系统提示词的各个分段。
 *
 * 分段顺序固定，稳定的在前：身份、正在说话的人、渠道、工具规则、近期笔记、当前时间。这样
 * 不变的前缀能命中提供方的提示词缓存；时间每次都变，所以放在最后。说话的人用名字称呼，
 * 规则里称“对方”，不设特殊称呼。
 *
 * @param input - 人设、正在说话的人、渠道、笔记和当前时间。
 * @returns 按顺序排列的分段；没有笔记时不含 `notes` 分段。
 */
export function buildSystemSections(input: SystemPromptInput): PromptSection[] {
    const { profile } = input;
    const sections: PromptSection[] = [
        { name: 'identity', text: `你是${profile.name}。\n${profile.persona}`.trim() },
        {
            name: 'person',
            text: [`现在和你说话的是${input.person.name}。`, input.person.notes]
                .filter(Boolean)
                .join('\n'),
        },
        { name: 'channel', text: `当前渠道：${input.channelLabel}。` },
        {
            name: 'tools',
            text: [
                '对外说话只能通过 send 工具。你在这里写的普通文本不会被任何人看到。',
                '回复对方时调用 send；说完且没有别的事要做时设置 end_turn。',
                '需要长期记住的事用 note_write 记下；需要回忆时先用 note_search。',
            ].join('\n'),
        },
    ];
    if (input.notes.length > 0) {
        sections.push({
            name: 'notes',
            text: `近期笔记：\n${input.notes.map((note) => `- ${note.text}`).join('\n')}`,
        });
    }
    sections.push({
        name: 'clock',
        text: `现在是 ${formatLocalTime(input.now, profile.timezone)}（${profile.timezone}）。`,
    });
    return sections;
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

/** 对方停止一次运行后，后续运行的模型在那个位置看到的说明。 */
export const INTERRUPT_MARKER = '[对方打断了你上一轮的回复。]';

/**
 * 从对话记录中选出交给模型的历史。
 *
 * 包含已读的消息、智能体实际发出的消息，以及对方停止运行的说明；系统提示只显示在对话
 * 页上，未读的消息留给读取它的运行，都不放进历史。从最新的一条往回取，直到用完
 * token 预算；最新的一条无论多长都会保留。
 *
 * @param items - 对话记录，按模型读到的顺序从旧到新排列，见 `CoreStore.listHistory`。
 * @param tokenBudget - 历史消息的估算 token 上限。
 * @returns 选中的对话记录，按从旧到新排列；用 {@link historyMessage} 转成模型消息。
 */
export function selectHistory(
    items: readonly ConversationItem[],
    tokenBudget: number,
): ConversationItem[] {
    const selected: ConversationItem[] = [];
    let used = 0;
    for (let index = items.length - 1; index >= 0; index -= 1) {
        const item = items[index]!;
        const message = historyMessage(item);
        if (!message) {
            continue;
        }
        const cost = estimateTokens(message.content);
        if (used + cost > tokenBudget && selected.length > 0) {
            break;
        }
        used += cost;
        selected.push(item);
    }
    return selected.reverse();
}

/**
 * 把一条对话记录转成模型消息。
 *
 * @param item - 对话记录。
 * @returns 已读的消息转成 `user`，智能体发出的消息转成 `assistant`，对方停止运行转成
 *   一条 `user` 说明；系统提示和未读消息返回 null。
 */
export function historyMessage(
    item: ConversationItem,
): (ModelMessage & { content: string }) | null {
    if (item.type === 'outbound') {
        return { role: 'assistant', content: item.outbound.text };
    }
    if (item.event.kind === 'interrupt') {
        return { role: 'user', content: INTERRUPT_MARKER };
    }
    if (item.event.kind !== 'message' || item.event.claimedAt === null) {
        return null;
    }
    return { role: 'user', content: item.event.text };
}

/**
 * 生成对话记录的引用，保存在运行上下文里。
 *
 * @param item - 对话记录。
 * @returns 事件或发送记录的编号。
 */
export function historyRef(item: ConversationItem): HistoryRef {
    return item.type === 'event'
        ? { type: 'event', id: item.event.id }
        : { type: 'outbound', id: item.outbound.id };
}

/**
 * 粗略估算文本的 token 数，用于裁剪历史。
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
