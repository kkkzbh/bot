import { MemoryError } from '../../types/memory.js';

/** Qwen3-Embedding ranks better when queries, but not documents, carry a task instruction. */
const QUERY_INSTRUCTION = 'Instruct: Given a chat message, retrieve memories about the people in the conversation that help answer it\nQuery:';

export interface EmbeddingClientOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

/** Client of the local llama.cpp embedding server; vectors come back unit-normalized. */
export class EmbeddingClient {
  readonly model: string;
  private readonly fetch: typeof fetch;

  constructor(private readonly options: EmbeddingClientOptions) {
    this.model = options.model;
    this.fetch = options.fetch ?? fetch;
  }

  get configured(): boolean {
    return !!this.options.baseUrl;
  }

  embedDocuments(texts: readonly string[], signal?: AbortSignal): Promise<Float32Array[]> {
    return this.request(texts, signal);
  }

  async embedQuery(text: string, signal?: AbortSignal): Promise<Float32Array> {
    return (await this.request([`${QUERY_INSTRUCTION}${text}`], signal))[0]!;
  }

  private async request(texts: readonly string[], signal?: AbortSignal): Promise<Float32Array[]> {
    if (!texts.length) return [];
    if (!this.configured) throw new MemoryError('embedding', 'embedding service is not configured');
    const timeout = AbortSignal.timeout(this.options.timeoutMs ?? 30_000);
    let response: Response;
    try {
      response = await this.fetch(`${this.options.baseUrl.replace(/\/+$/, '')}/v1/embeddings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.options.apiKey}` },
        body: JSON.stringify({ input: texts }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (cause) {
      throw new MemoryError('embedding', `embedding request failed: ${cause instanceof Error ? cause.message : String(cause)}`, {}, { cause });
    }
    const body = await response.text();
    if (!response.ok) {
      throw new MemoryError('embedding', `embedding service returned HTTP ${response.status}`, {
        httpStatus: response.status, providerMessage: body.slice(0, 300),
      });
    }
    let data: Array<{ index: number; embedding: number[] }>;
    try {
      data = (JSON.parse(body) as { data: typeof data }).data;
    } catch (cause) {
      throw new MemoryError('embedding', 'embedding service returned invalid JSON', { httpStatus: response.status }, { cause });
    }
    if (!Array.isArray(data) || data.length !== texts.length) {
      throw new MemoryError('embedding', `embedding service returned ${Array.isArray(data) ? data.length : 0} vectors for ${texts.length} inputs`);
    }
    return [...data].sort((a, b) => a.index - b.index).map((item) => Float32Array.from(item.embedding));
  }
}

export function toVectorBuffer(vector: Float32Array): ArrayBuffer {
  return vector.buffer.slice(vector.byteOffset, vector.byteOffset + vector.byteLength) as ArrayBuffer;
}

export function fromVectorBuffer(buffer: ArrayBuffer | ArrayBufferView): Float32Array {
  if (ArrayBuffer.isView(buffer)) return new Float32Array(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
  return new Float32Array(buffer);
}

/** Dot product; equals cosine similarity for the unit-normalized vectors the server returns. */
export function similarity(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length && i < b.length; i++) sum += a[i]! * b[i]!;
  return sum;
}
