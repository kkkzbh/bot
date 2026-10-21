import type { MessageContent, MessageType } from '@langchain/core/messages'
import { createHash } from 'crypto'
interface PresetResolution { source: 'fixed' | 'conversation' | 'presetLane' | 'constraintDefault' | 'globalDefault'; presetId: string; bindingKey: string }

export type ContextTraceStage =
    | 'system_prompts'
    | 'after_system_prompts'
    | 'chat_history'
    | 'long_history'
    | 'injections'
    | 'input'
    | 'scratchpad'
    | 'after_scratchpad'
    | 'tools'

export type ContextTraceStatus = 'candidate' | 'included' | 'dropped'

/** Logical cache segment for the assembled model context. */
export type ContextCacheClass = 'stable' | 'conversation' | 'turn' | 'volatile'

export type ContextTraceDropReason =
    | 'empty'
    | 'history_budget'
    | 'document_budget'
    | 'lore_budget'
    | 'missing_template'
    | 'model_crop'

export interface ContextTraceSource {
    kind:
        | 'instructions'
        | 'preset'
        | 'history'
        | 'long_memory'
        | 'knowledge'
        | 'document'
        | 'lore'
        | 'authors_note'
        | 'input'
        | 'scratchpad'
        | 'injection'
        | 'runtime'
        | 'model_input'
    name: string
    path?: string
    authority?: string
    trust?: string
    ttl?: string
}

export interface ContextTraceEntry {
    id: string
    messageId?: string
    parentMessageId?: string
    stage: ContextTraceStage
    source: ContextTraceSource
    role: MessageType | 'document'
    content: MessageContent
    tokenEstimate: number
    status: ContextTraceStatus
    reason?: ContextTraceDropReason
    cacheClass?: ContextCacheClass
    assembledOrder?: number
    finalOrder?: number
}

export interface ModelContextMessage {
    id: string
    role: MessageType
    name?: string
    content: MessageContent
    tokenEstimate: number
    stage: ContextTraceStage
    source: ContextTraceSource
    cacheClass?: ContextCacheClass
    qqbotContext?: {
        source?: string
        title?: string
        authority?: string
        trust?: string
        ttl?: string
        payloadKind?: string
    }
    toolCallId?: string
    toolCalls?: {
        id?: string
        name: string
        args?: unknown
    }[]
}

export interface ModelContextTool {
    name: string
    description: string
    schema: unknown
}

export interface ModelContextPayload {
    callId: string
    callOrdinal: number
    requestId: string
    conversationId: string
    platform: string
    model: string
    canonicalModel?: string
    transportModel?: string
    requestMode?: string
    stream: boolean
    semanticStage: 'before_model_invoke'
    contextLimit: number
    modelContextSize: number
    estimatedTokens: number
    assembledCount: number
    finalCount: number
    truncated: boolean
    assembledMessages: ModelContextMessage[]
    finalMessages: ModelContextMessage[]
    trace: ContextTraceEntry[]
    tools: ModelContextTool[]
    stablePrefixHash?: string
    ledgerHash?: string
    suffixHash?: string
    toolsetHash?: string
    compactionEpoch?: number
    presetId?: string
    presetRevision?: string
    presetResolution?: PresetResolution
    createdAt: Date
}

export interface DataUrlSummary {
    mimeType: string
    size: number
    sha256: string
    malformed: boolean
}

const DATA_URL_MIME_TYPE = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/iu
const DATA_URL_TOKEN = /data:[^\s<>"']*/giu
const BASE64_PAYLOAD =
    /^(?:[a-z0-9+/]{4})*(?:[a-z0-9+/]{2}==|[a-z0-9+/]{3}=)?$/iu

function decodePercentEncodedData(payload: string): Buffer {
    const bytes: number[] = []
    for (let index = 0; index < payload.length; index += 1) {
        if (payload[index] === '%') {
            const encoded = payload.slice(index + 1, index + 3)
            if (!/^[a-f0-9]{2}$/iu.test(encoded)) {
                throw new Error('Invalid percent-encoded data URL payload')
            }
            bytes.push(Number.parseInt(encoded, 16))
            index += 2
            continue
        }

        const codePoint = payload.codePointAt(index)
        if (codePoint == null) continue
        const encoded = Buffer.from(String.fromCodePoint(codePoint), 'utf8')
        bytes.push(...encoded)
        if (codePoint > 0xffff) index += 1
    }
    return Buffer.from(bytes)
}

function decodeBase64Data(payload: string): Buffer {
    const normalized = payload
        .replaceAll(/\s/gu, '')
        .replaceAll('-', '+')
        .replaceAll('_', '/')
    if (!BASE64_PAYLOAD.test(normalized)) {
        throw new Error('Invalid base64 data URL payload')
    }
    return Buffer.from(normalized, 'base64')
}

export function summarizeDataUrl(value: string): DataUrlSummary | null {
    if (!value.toLowerCase().startsWith('data:')) return null

    const separator = value.indexOf(',')
    const metadata = separator < 0 ? value.slice(5) : value.slice(5, separator)
    const payload = separator < 0 ? '' : value.slice(separator + 1)
    const parts = metadata.split(';')
    let mimeType = 'text/plain'
    let base64 = false
    let malformed = separator < 0

    if (parts[0]) {
        if (DATA_URL_MIME_TYPE.test(parts[0])) {
            mimeType = parts.shift() as string
        } else {
            malformed = true
            parts.shift()
        }
    } else {
        parts.shift()
    }

    for (const part of parts) {
        if (part.toLowerCase() === 'base64') {
            if (base64) malformed = true
            base64 = true
            continue
        }
        if (!/^[a-z0-9!#$&^_.+-]+=[^;]*$/iu.test(part)) {
            malformed = true
        }
    }

    let bytes: Buffer
    try {
        bytes = base64
            ? decodeBase64Data(payload)
            : decodePercentEncodedData(payload)
    } catch {
        malformed = true
        bytes = Buffer.from(payload, 'utf8')
    }

    return {
        mimeType,
        size: bytes.byteLength,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        malformed
    }
}

function formatDataUrlSummary(summary: DataUrlSummary): string {
    return (
        `[data omitted: ${summary.mimeType}, ${summary.size} bytes, ` +
        `sha256:${summary.sha256}${summary.malformed ? ', malformed' : ''}]`
    )
}

export function redactDataUrls(value: string): string {
    const trimmed = value.trimStart()
    const exact = summarizeDataUrl(trimmed)
    if (exact != null) return formatDataUrlSummary(exact)

    return value.replace(DATA_URL_TOKEN, (candidate) => {
        const summary = summarizeDataUrl(candidate)
        return summary == null
            ? '[data URL omitted: malformed]'
            : formatDataUrlSummary(summary)
    })
}

const HTTP_URL_TOKEN =
    /\bhttps?:\/\/[^\s<>"'`，。；！？、）》」』】〉〕〗〙〛]+/giu

function splitUrlSuffix(value: string): [url: string, suffix: string] {
    let end = value.length
    while (end > 0) {
        const tail = value[end - 1]
        if (['.', ',', ';', '!'].includes(tail)) {
            end -= 1
            continue
        }
        const opening =
            tail === ')' ? '(' : tail === ']' ? '[' : tail === '}' ? '{' : null
        if (opening == null) break
        const candidate = value.slice(0, end)
        const openingCount = candidate.split(opening).length - 1
        const closingCount = candidate.split(tail).length - 1
        if (closingCount <= openingCount) break
        end -= 1
    }
    return [value.slice(0, end), value.slice(end)]
}

export function redactSensitiveUrls(value: string): string {
    return value.replace(HTTP_URL_TOKEN, (raw) => {
        const [candidate, suffix] = splitUrlSuffix(raw)
        try {
            const url = new URL(candidate)
            url.username = ''
            url.password = ''
            for (const key of [...url.searchParams.keys()]) {
                url.searchParams.set(key, '[redacted]')
            }
            url.hash = ''
            return `${url.toString()}${suffix}`
        } catch {
            return `[invalid URL redacted]${suffix}`
        }
    })
}

declare module 'koishi' {
    interface Events {
        'qqbot/model-context'(payload: ModelContextPayload): Promise<void>
    }
}
