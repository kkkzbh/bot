import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { RealtimeWindowItem } from '../../../types/realtime-window.js';
import type { ReplyDeliveryCheckpointRecord } from '../delivery/checkpoint-store.js';
import {
  AIMessage,
  SystemMessage,
  type BaseMessage,
  type StoredMessage,
  mapChatMessagesToStoredMessages,
  mapStoredMessagesToChatMessages,
} from '@langchain/core/messages';
import { createKeyedStrandRunner } from '../../shared/outbound/strand.js';

export interface ContextItem {
  id: string;
  turnId: string;
  message: StoredMessage;
  tokens: number;
  settled: boolean;
}
export interface DialogueState {
  version: 1;
  revision: number;
  tokenizer: string;
  items: ContextItem[];
  summary: string;
  summaryTokens: number;
}
export function createDialogueStore(baseDir: string): DialogueStore {
  return new DialogueStore(join(dirname(resolve(baseDir, process.env.SQLITE_PATH || './data/koishi.db')), 'dialogue'));
}
export class DialogueStore {
  private readonly strand = createKeyedStrandRunner();
  constructor(readonly root: string) {}

  async archiveDelivery(record: ReplyDeliveryCheckpointRecord): Promise<void> {
    const revision = createHash('sha256').update(JSON.stringify(record)).digest('hex');
    await this.event(record.conversationId, `${record.requestId}:delivery-state:${revision}`, record);
  }
  private directory(id: string): string {
    return join(this.root, createHash('sha256').update(id).digest('hex'));
  }
  async read(id: string): Promise<DialogueState | undefined> {
    try {
      return JSON.parse(
        await readFile(join(this.directory(id), 'context.json'), 'utf8'),
      ) as DialogueState;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }
  private async write(path: string, value: unknown): Promise<void> {
    const temp = `${path}.${randomUUID()}`;
    const file = await open(temp, 'wx', 0o600);
    try {
      await file.writeFile(JSON.stringify(value));
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temp, path);
    const dir = await open(join(path, '..'), 'r');
    try {
      await dir.sync();
    } finally {
      await dir.close();
    }
  }
  async remove(id: string): Promise<void> {
    await this.strand.run(id, () =>
      rm(this.directory(id), { recursive: true, force: true }),
    );
  }
  async artifact(id: string, text: string): Promise<string> {
    const ref = createHash('sha256').update(text).digest('hex');
    const dir = join(this.directory(id), 'artifacts');
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await this.write(join(dir, `${ref}.json`), text);
    return ref;
  }
  async readArtifact(id: string, ref: string, offset: number): Promise<string> {
    if (
      !/^[a-f0-9]{64}$/.test(ref) ||
      !Number.isSafeInteger(offset) ||
      offset < 0
    )
      throw new Error('Invalid dialogue artifact reference or offset.');
    const text = JSON.parse(
      await readFile(
        join(this.directory(id), 'artifacts', `${ref}.json`),
        'utf8',
      ),
    ) as string;
    return JSON.stringify({
      text: text.slice(offset, offset + 8000),
      nextOffset: offset + 8000 < text.length ? offset + 8000 : null,
    });
  }
  async readEvent(id: string, eventId: string): Promise<unknown> {
    const key = createHash('sha256').update(eventId).digest('hex');
    try {
      const record = JSON.parse(
        await readFile(
          join(this.directory(id), 'archive', `${key}.json`),
          'utf8',
        ),
      );
      if (record.value?.artifactRef)
        return JSON.parse(
          JSON.parse(
            await readFile(
              join(
                this.directory(id),
                'artifacts',
                `${record.value.artifactRef}.json`,
              ),
              'utf8',
            ),
          ),
        );
      return record.value;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }
  async event(id: string, eventId: string, value: unknown): Promise<void> {
    await this.strand.run(`event:${id}:${eventId}`, async () => {
      const existing = await this.readEvent(id, eventId);
      if (existing !== undefined) {
        if (JSON.stringify(existing) !== JSON.stringify(value))
          throw new Error(
            'Dialogue archive event ID was reused with different content.',
          );
        return;
      }
      const dir = join(this.directory(id), 'archive');
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const key = createHash('sha256').update(eventId).digest('hex');
      const raw = JSON.stringify(value);
      const data =
        raw.length > 16000
          ? { artifactRef: await this.artifact(id, raw) }
          : value;
      await this.write(join(dir, `${key}.json`), {
        eventId,
        time: Date.now(),
        value: data,
      });
    });
  }
  async update(
    id: string,
    change: (state: DialogueState) => Promise<void> | void,
  ): Promise<DialogueState> {
    return this.strand.run(id, async () => {
      const state = await this.read(id);
      if (!state) throw new Error('Dialogue context has not been initialized.');
      await change(state);
      state.revision++;
      await this.write(join(this.directory(id), 'context.json'), state);
      return state;
    });
  }
  async initialize(
    id: string,
    tokenizer: string,
    initialMessages: BaseMessage[],
    count: (msg: BaseMessage) => Promise<number>,
  ): Promise<void> {
    await this.strand.run(id, async () => {
      if (await this.read(id)) return;
      await mkdir(this.directory(id), { recursive: true, mode: 0o700 });
      const items: ContextItem[] = [];
      let turnId = 'initial';
      for (const [index, msg] of initialMessages.entries()) {
        if (msg.getType() === 'human') turnId = `initial:${index}`;
        const item = {
          id: msg.id ?? `initial:${index}`,
          turnId,
          message: mapChatMessagesToStoredMessages([msg])[0],
          tokens: await count(msg),
          settled: true,
        };
        await this.event(id, `initial:${index}`, item);
        items.push(item);
      }
      await this.write(join(this.directory(id), 'context.json'), {
        version: 1,
        revision: 0,
        tokenizer,
        items,
        summary: '',
        summaryTokens: 0,
      } satisfies DialogueState);
    });
  }
  async append(
    id: string,
    turnId: string,
    itemId: string,
    msg: BaseMessage,
    tokens: number,
  ): Promise<void> {
    const item: ContextItem = {
      id: itemId,
      turnId,
      message: mapChatMessagesToStoredMessages([msg])[0],
      tokens,
      settled: false,
    };
    await this.event(id, itemId, item);
    await this.update(id, (state) => {
      if (!state.items.some((entry) => entry.id === itemId))
        state.items.push(item);
    });
  }
  async appendGroupWindow(id: string, beforeId: string, items: RealtimeWindowItem[]): Promise<void> {
    for (const item of items) {
      if (item.original) await this.artifact(id, item.original);
      await this.event(id, item.id, {
        type: 'group_input',
        content: item.original ? JSON.parse(item.original) : item.message.content,
      });
    }
    await this.update(id, (live) => {
      const index = live.items.findIndex((item) => item.id === beforeId);
      if (index < 0) throw new Error('Group window lost its activation input boundary.');
      const known = new Set(live.items.map((item) => item.id));
      live.items.splice(index, 0, ...items.filter((item) => !known.has(item.id)).map((item) => ({
        id: item.id, turnId: item.id, settled: true, tokens: item.tokens,
        message: mapChatMessagesToStoredMessages([item.message])[0],
      })));
    });
  }

  messages(state: DialogueState): BaseMessage[] {
    return [
      ...(state.summary
        ? [new SystemMessage(`Earlier conversation summary:\n${state.summary}`)]
        : []),
      ...mapStoredMessagesToChatMessages(
        state.items.map((item) => item.message),
      ),
    ];
  }
  async reconcile(
    id: string,
    turnId: string,
    text: string,
    count: (msg: BaseMessage) => Promise<number>,
  ): Promise<boolean> {
    const state = await this.read(id);
    if (!state) return false;
    const receipt = await this.readEvent(id, `${turnId}:delivery`);
    if (
      receipt &&
      JSON.stringify(receipt) !== JSON.stringify({ type: 'delivery', text })
    )
      throw new Error('Confirmed dialogue delivery cannot be rewritten.');
    const found = state.items.some((item) => item.turnId === turnId);
    if (!found) return !!receipt;
    const msg = text
      ? new AIMessage(text)
      : new SystemMessage(
          'Delivery status: no final reply was confirmed delivered for the preceding turn.',
        );
    const item: ContextItem = {
      id: `${turnId}:visible`,
      turnId,
      message: mapChatMessagesToStoredMessages([msg])[0],
      tokens: await count(msg),
      settled: true,
    };
    await this.event(id, `${turnId}:delivery`, { type: 'delivery', text });
    await this.update(id, (live) => {
      const last = live.items.map((entry) => entry.turnId).lastIndexOf(turnId);
      const before = live.items
        .slice(0, last + 1)
        .filter(
          (entry) => entry.turnId !== turnId || entry.message.type === 'human',
        )
        .map((entry) =>
          entry.turnId === turnId ? { ...entry, settled: true } : entry,
        );
      live.items = [...before, item, ...live.items.slice(last + 1)];
    });
    return true;
  }
}

/** Counts immutable content once per tokenizer version, bounded by the live cache. */
export class TokenLedger {
  private readonly cache = new Map<string, Promise<number>>();
  constructor(
    readonly version: string,
    private readonly tokenize: (text: string) => Promise<number>,
  ) {}
  text(text: string): Promise<number> {
    const key = createHash('sha256')
      .update(this.version)
      .update(text)
      .digest('hex');
    let value = this.cache.get(key);
    if (!value) {
      value = this.tokenize(text);
      this.cache.set(key, value);
      if (this.cache.size > 4096)
        this.cache.delete(this.cache.keys().next().value!);
      value.catch(() => {
        this.cache.delete(key);
      });
    }
    return value;
  }
  message(msg: BaseMessage): Promise<number> {
    const data = mapChatMessagesToStoredMessages([msg])[0];
    const content = Array.isArray(msg.content)
      ? msg.content
          .map((part) => (part.type === 'text' ? part.text : ''))
          .join('\n')
      : msg.content;
    const images = Array.isArray(msg.content)
      ? msg.content.filter((part) => part.type === 'image_url').length
      : 0;
    return this.text(
      JSON.stringify({
        role: data.type,
        content,
        name: msg.name,
        tool_calls: 'tool_calls' in msg ? msg.tool_calls : undefined,
        tool_call_id: data.data.tool_call_id,
      }),
    ).then((n) => n + 4 + images * 2048);
  }
}
