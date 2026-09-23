import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  AIMessage,
  AIMessageChunk,
  HumanMessage,
  SystemMessage,
  ToolMessage,
} from '@langchain/core/messages';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DialogueStore,
  TokenLedger,
} from '../src/plugins/reply/dialogue/store.js';
import { DialogueContext, dialoguePrompt } from '../src/plugins/reply/dialogue/context.js';
import type { ChatLunaChatModel } from 'koishi-plugin-chatluna/llm-core/platform/model';

const dirs: string[] = [];
async function store() {
  await mkdir(join(process.cwd(), '.runtime/tmp'), { recursive: true });
  const dir = await mkdtemp(join(process.cwd(), '.runtime/tmp/dialogue-test-'));
  dirs.push(dir);
  return new DialogueStore(dir);
}
afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe('dialogue archive and current context', () => {
  it('keeps turn metadata at its input boundary while continuations append', async () => {
    const db = await store();
    await db.initialize('c', 'test', [], async () => 1);
    await db.update('c', (state) => { state.summary = 'Earlier conversation'; state.summaryTokens = 1; });
    await db.append('c', 'window', 'group', new HumanMessage('Recent group chat'), 1);
    await db.append('c', 'turn', 'input', new HumanMessage('Read this PDF'), 1);
    const prefix = [new SystemMessage('Fixed instructions')];
    const metadata = [new HumanMessage('Current user metadata'), new HumanMessage('Attachment catalog')];
    const initial = dialoguePrompt(db, (await db.read('c'))!, 'input', prefix, metadata);
    expect(initial.map((message) => message.content)).toEqual([
      'Fixed instructions', 'Earlier conversation summary:\nEarlier conversation',
      'Recent group chat', 'Read this PDF', 'Current user metadata', 'Attachment catalog',
    ]);
    await db.append('c', 'turn', 'call', new AIMessage({ content: '', tool_calls: [{ id: 'read', name: 'file_read', args: {} }] }), 1);
    await db.append('c', 'turn', 'result', new ToolMessage({ tool_call_id: 'read', content: 'PDF text' }), 1);
    await db.append('c', 'turn', 'update', new HumanMessage('Also check the title'), 1);
    const state = (await db.read('c'))!;
    const next = dialoguePrompt(db, state, 'input', prefix, metadata);
    expect(next.slice(0, initial.length).map((message) => message.toDict())).toEqual(initial.map((message) => message.toDict()));
    expect(next.slice(initial.length).map((message) => message.getType())).toEqual(['ai', 'tool', 'human']);
    expect(() => dialoguePrompt(db, state, 'missing', prefix, metadata)).toThrow('lost its current turn input');
  });

  it('recognizes confirmed delivery after its active turn has been compacted away', async () => {
    const db = await store();
    await db.initialize('c', 'test', [], async () => 1);
    await db.append('c', 't', 'input', new HumanMessage('hello'), 1);
    await db.reconcile('c', 't', 'hi', async () => 1);
    await db.update('c', (state) => {
      state.items = [];
      state.summary = 'Earlier greetings.';
    });
    expect(
      await new DialogueStore(db.root).reconcile('c', 't', 'hi', async () => 1),
    ).toBe(true);
    expect((await db.read('c'))!.items).toEqual([]);
    await expect(
      db.reconcile('c', 't', 'different', async () => 1),
    ).rejects.toThrow('cannot be rewritten');
  });

  it('persists raw execution while projecting only human inputs and confirmed replies into completed turns', async () => {
    const db = await store();
    await db.initialize('c', 'test', [], async () => 1);
    await db.append('c', 't', 'input', new HumanMessage('hello'), 1);
    await db.append(
      'c',
      't',
      'model',
      new AIMessage({
        content: '',
        tool_calls: [{ id: 'call', name: 'search', args: {} }],
      }),
      5,
    );
    await db.append(
      'c',
      't',
      'tool',
      new ToolMessage({ content: 'internal', tool_call_id: 'call' }),
      3,
    );
    await db.append(
      'c',
      'next',
      'new',
      new HumanMessage('another question'),
      1,
    );
    await db.reconcile(
      'c',
      't',
      'confirmed speech\nfinal answer',
      async () => 2,
    );
    const state = (await db.read('c'))!;
    expect(db.messages(state).map((m) => m.content)).toEqual([
      'hello',
      'confirmed speech\nfinal answer',
      'another question',
    ]);
    expect(state.items.map((item) => item.settled)).toEqual([
      true,
      true,
      false,
    ]);
    await db.reconcile(
      'c',
      't',
      'confirmed speech\nfinal answer',
      async () => 2,
    );
    expect((await db.read('c'))!.items).toHaveLength(3);
    const [dir] = await readdir(db.root);
    expect(await readdir(join(db.root, dir, 'archive'))).toHaveLength(5);
    expect(await new DialogueStore(db.root).read('c')).toEqual(
      await db.read('c'),
    );
  });
  it('isolates large artifacts by conversation and exposes bounded pages', async () => {
    const db = await store();
    const ref = await db.artifact('c', 'x'.repeat(20000));
    expect(JSON.parse(await db.readArtifact('c', ref, 0))).toEqual({
      text: 'x'.repeat(8000),
      nextOffset: 8000,
    });
    await expect(db.readArtifact('other', ref, 0)).rejects.toThrow();
    await expect(db.readArtifact('c', '../secrets', 0)).rejects.toThrow(
      'Invalid',
    );
  });
  it('reuses token counts across metadata and identity changes without recounting unchanged content', async () => {
    const tokenize = vi.fn(async (text: string) => text.length);
    const ledger = new TokenLedger('v1', tokenize);
    await ledger.message(
      new HumanMessage({
        content: 'hello',
        id: 'a',
        response_metadata: { trace: 'first' },
      }),
    );
    await ledger.message(
      new HumanMessage({
        content: 'hello',
        id: 'b',
        response_metadata: { trace: 'second' },
      }),
    );
    expect(tokenize).toHaveBeenCalledTimes(1);
    await ledger.message(new HumanMessage('changed'));
    expect(tokenize).toHaveBeenCalledTimes(2);
    expect(
      await ledger.message(
        new HumanMessage({
          content: [
            {
              type: 'image_url',
              image_url: 'data:image/png;base64,' + 'x'.repeat(10000),
            },
          ],
        }),
      ),
    ).toBeLessThan(3000);
  });
  it('commits a completed summary prefix while preserving concurrently appended input', async () => {
    const db = await store();
    const history = Array.from(
      { length: 20 },
      (_, i) => new HumanMessage(`message ${i}`),
    );
    await db.initialize('c', 'test', history, async () => 100);
    let release!: () => void;
    let entered!: () => void;
    const started = new Promise<void>((r) => {
      entered = r;
    });
    const wait = new Promise<void>((r) => {
      release = r;
    });
    const model = {
      getModelMaxContextSize: () => 128000,
      async *streamPrepared() {
        entered();
        await wait;
        yield { message: new AIMessageChunk({ content: '', tool_calls: [{ id: 'summary', name: 'record_conversation_summary', args: { summary: 'old topics' } }] }) };
      },
    } as unknown as ChatLunaChatModel;
    const context = new DialogueContext(db);
    const job = context.compact(
      'c',
      model,
      new TokenLedger('test', async () => 10),
      1000,
    );
    await started;
    await db.append('c', 'live', 'new', new HumanMessage('new input'), 1);
    release();
    await job;
    const state = (await db.read('c'))!;
    expect(state.summary).toBe('old topics');
    expect(state.items.at(-1)?.id).toBe('new');
    expect(state.items.filter((item) => item.settled)).toHaveLength(5);
  });
  it('rejects a compaction result if the model token index changed while it was running', async () => {
    const db = await store();
    await db.initialize('c', 'model-a', Array.from({ length: 20 }, (_, i) => new HumanMessage(`fact ${i}`)), async () => 100);
    const model = { getModelMaxContextSize: () => 16000, async *streamPrepared() {
      await db.update('c', state => { state.tokenizer = 'model-b'; });
      yield { message: new AIMessageChunk({ content: '', tool_calls: [{ id: 'summary', name: 'record_conversation_summary', args: { summary: 'Old facts.' } }] }) };
    } } as unknown as ChatLunaChatModel;
    await expect(new DialogueContext(db).compact('c', model, new TokenLedger('model-a', async () => 10), 1000)).rejects.toThrow('prefix changed');
    const state = (await db.read('c'))!;
    expect(state.tokenizer).toBe('model-b');
    expect(state.summary).toBe('');
    expect(state.items).toHaveLength(20);
  });
  it('summarizes image references without serializing image bytes as language input', async () => {
    const db = await store();
    const image = 'data:image/png;base64,' + 'A'.repeat(600000);
    await db.initialize('c', 'test', [new HumanMessage({ content: [{ type: 'image_url', image_url: image }] }), ...Array.from({ length: 20 }, (_, i) => new HumanMessage(`discussion ${i}`))], async () => 100);
    let source = '';
    const model = { getModelMaxContextSize: () => 16000, async *streamPrepared(messages: any[]) { source = messages[1].content; yield { message: new AIMessageChunk({ content: '', tool_calls: [{ id: 'summary', name: 'record_conversation_summary', args: { summary: 'Earlier image discussion.' } }] }) }; } } as unknown as ChatLunaChatModel;
    await new DialogueContext(db).compact('c', model, new TokenLedger('test', async text => Math.ceil(text.length / 4)), 1000);
    expect(source).toContain('attachment retained');
    expect(source).not.toContain(image);
    expect(JSON.stringify(await db.readEvent('c', 'initial:0'))).toContain(image);
  });
  it('rejects an ordinary model reply without discarding the completed context', async () => {
    const db = await store();
    await db.initialize('c', 'test', Array.from({ length: 20 }, (_, i) => new HumanMessage(`fact ${i}`)), async () => 100);
    const before = await db.read('c');
    const model = { getModelMaxContextSize: () => 16000, async *streamPrepared() { yield { message: new AIMessageChunk('How was your day?') }; } } as unknown as ChatLunaChatModel;
    await expect(new DialogueContext(db).compact('c', model, new TokenLedger('test', async () => 10), 1000)).rejects.toThrow('required summary action');
    expect(await db.read('c')).toEqual(before);
  });
  it('does not compact an unfinished turn or silently discard context after provider failure', async () => {
    const db = await store();
    await db.initialize('c', 'test', [], async () => 1);
    await db.append('c', 'live', 'input', new HumanMessage('unfinished'), 500);
    const model = { streamPrepared: vi.fn() } as unknown as ChatLunaChatModel;
    const before = await db.read('c');
    await expect(
      new DialogueContext(db).compact(
        'c',
        model,
        new TokenLedger('test', async () => 1),
        100,
        'live',
      ),
    ).rejects.toThrow();
    expect(await db.read('c')).toEqual(before);
    expect(model.streamPrepared).not.toHaveBeenCalled();
  });
});
