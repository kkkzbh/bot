import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RealtimeMessageEntry } from '../../../src/plugins/realtime-message/types.js';
import type { RealtimeWindowItem } from '../../../src/types/realtime-window.js';
import { createRealtimeWindow } from '../../../src/plugins/realtime-message/window.js';
import { realtimeMessageCache } from '../../../src/plugins/realtime-message/cache.js';
vi.mock('koishi', () => ({ h: { parse: () => [] } }));
const scope = 'onebot:bot:group:g';
const session = { platform: 'onebot', bot: { selfId: 'bot' }, guildId: 'g', channelId: 'g', userId: 'user', messageId: 'trigger' } as any;
function append(id: string, text = id) {
  const entry: RealtimeMessageEntry = { groupScopeKey: scope, messageId: id, userId: 'user', speakerName: '甲',
    capturedAt: 1000, modalities: ['text' as const], text, imageUrls: [], voiceTranscript: null, sessionSnapshot: session };
  realtimeMessageCache.append(scope, entry);
  return entry;
}
afterEach(() => realtimeMessageCache.clear());
describe('token-budgeted group window', () => {
  it('admits over 12 messages, excludes activation, and preserves chronological speaker-tagged content', async () => {
    for (let n = 0; n < 100; n++) append(String(n));
    append('trigger');
    let saved: RealtimeWindowItem[] = [];
    await createRealtimeWindow(6000, async () => true).consume({ session, budget: 10000,
      count: async () => 50, persist: async items => { saved = items; } });
    expect(saved).toHaveLength(100);
    expect(saved[0].message.content).toContain('speaker_name="甲"] 0');
    expect(saved[99].message.content).toContain('] 99');
    expect(saved.reduce((n, item) => n + item.tokens, 0)).toBe(5000);
    expect(realtimeMessageCache.get(scope)).toEqual([]);
  });
  it('selects a recent suffix by tokens and preserves arrivals during persistence', async () => {
    append('old'); append('recent'); append('last');
    let saved: RealtimeWindowItem[] = [];
    await createRealtimeWindow(200, async () => true).consume({ session, budget: 150,
      count: async () => 70, persist: async items => { saved = items; append('new'); } });
    expect(saved.map(x => x.message.content)).toEqual([
      expect.stringContaining('] recent'), expect.stringContaining('] last'),
    ]);
    expect(realtimeMessageCache.get(scope).map(x => x.messageId)).toEqual(['new']);
  });
  it('keeps image and voice content inside the measured message and clips an oversized item explicitly', async () => {
    const entry = append('media', '看图');
    entry.imageUrls = ['https://example.com/image.png'];
    entry.voiceTranscript = '补充语音';
    let saved: RealtimeWindowItem[] = [];
    const service = createRealtimeWindow(6000, async () => true);
    await service.consume({ session, budget: 6000, count: async () => 2048,
      persist: async items => { saved = items; } });
    expect(saved[0].message.content).toEqual(expect.arrayContaining([
      { type: 'image_url', image_url: { url: 'https://example.com/image.png' } },
      expect.objectContaining({ type: 'text', text: expect.stringContaining('补充语音') }),
    ]));
    append('large', '很长的文本'.repeat(500));
    await service.consume({ session, budget: 300, count: async msg => String(msg.content).length,
      persist: async items => { saved = items; } });
    expect(saved[0].tokens).toBeLessThanOrEqual(300);
    expect(saved[0].original).toContain('很长的文本'.repeat(500));
    expect(saved[0].message.content).toContain('完整内容');
  });

  it('keeps uncommitted entries after persistence failure and retries stable IDs', async () => {
    append('one');
    const service = createRealtimeWindow(6000, async () => true);
    const saved: string[] = [];
    await expect(service.consume({ session, budget: 6000, count: async () => 50,
      persist: async items => { saved.push(items[0].id); throw new Error('disk'); } })).rejects.toThrow('disk');
    expect(realtimeMessageCache.get(scope)).toHaveLength(1);
    await service.consume({ session, budget: 6000, count: async () => 50,
      persist: async items => { expect(items[0].id).toBe(saved[0]); } });
    expect(realtimeMessageCache.get(scope)).toEqual([]);
  });
});
