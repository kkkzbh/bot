import './genshin-fixture.js';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  formatGenshinPreviewCodeReply,
  GenshinPreviewCodeClient,
  GenshinPreviewCodeError,
  type GenshinPreviewCodeInfo,
} from '../src/plugins/genshin/preview-codes.js';
import { createPreviewCodeFetch, createTempDir, jsonResponse, previewCodeInfo, previewCodesPayload, previewPostsPayload } from './genshin-fixture.js';

describe('genshin preview code client', () => {
  const now = Date.parse('2026-08-01T00:00:00+08:00');

  it('returns the latest official CN preview information and exactly three codes', async () => {
    const fetchImpl = createPreviewCodeFetch();
    const client = new GenshinPreviewCodeClient({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => now,
      memoryCacheTtlMs: 0,
    });

    const result = await client.queryLatest();

    expect(result).toEqual(previewCodeInfo());
    expect(formatGenshinPreviewCodeReply(result, now)).toBe([
      '《原神》7.0版本「无神怜爱的雪国」前瞻特别节目',
      '直播状态：已结束',
      '兑换截止：2026-08-03 12:00（UTC+8，未过期）',
      '',
      '1. 无神怜爱的雪国',
      '   原石*100 精锻用魔矿*10',
      '2. 欢迎来到至冬',
      '   原石*100 大英雄的经验*5',
      '3. 冰中雪影奥黛塔',
      '   原石*100 摩拉*50000',
      '',
      '来源：米游社官方前瞻直播',
    ].join('\n'));
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(new URL(String(fetchImpl.mock.calls[0]?.[0])).searchParams.get('uid')).toBe('75276539');
    expect(new URL(String(fetchImpl.mock.calls[0]?.[0])).searchParams.get('size')).toBe('100');
    expect(fetchImpl.mock.calls[1]?.[1]?.headers).toMatchObject({
      'x-rpc-act_id': 'ea202607241851454675',
    });
    expect(new URL(String(fetchImpl.mock.calls[2]?.[0])).searchParams.get('version')).toBe('340cd7');
  });

  it('persists a verified snapshot and uses it after the live activity API is archived', async () => {
    const dir = createTempDir();
    const cachePath = join(dir, 'preview-codes.json');
    const firstFetch = createPreviewCodeFetch();
    const firstClient = new GenshinPreviewCodeClient({
      fetchImpl: firstFetch as unknown as typeof fetch,
      cachePath,
      now: () => now,
      memoryCacheTtlMs: 0,
    });
    await firstClient.queryLatest();

    const stored = JSON.parse(await readFile(cachePath, 'utf8')) as { data?: GenshinPreviewCodeInfo };
    expect(stored.data).toMatchObject({
      actId: 'ea202607241851454675',
      codes: [{ code: '无神怜爱的雪国' }, { code: '欢迎来到至冬' }, { code: '冰中雪影奥黛塔' }],
    });

    const archivedFetch = vi.fn(async () => jsonResponse(previewPostsPayload()));
    const restartedClient = new GenshinPreviewCodeClient({
      fetchImpl: archivedFetch as unknown as typeof fetch,
      cachePath,
      now: () => now,
      memoryCacheTtlMs: 0,
    });

    await expect(restartedClient.queryLatest()).resolves.toEqual(previewCodeInfo());
    expect(archivedFetch).toHaveBeenCalledTimes(1);
  });

  it('reports when all three codes have not been issued yet', async () => {
    const fetchImpl = createPreviewCodeFetch({
      codes: previewCodesPayload().slice(0, 2),
    });
    const client = new GenshinPreviewCodeClient({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => now,
      memoryCacheTtlMs: 0,
    });

    const error = await client.queryLatest().catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(GenshinPreviewCodeError);
    expect(error).toMatchObject({ stage: 'codes', retcode: 0 });
    expect((error as Error).message).toBe('原神7.0前瞻的 3 个兑换码尚未全部发放（当前 2 个），请稍后再查。');
  });

  it('preserves the failed stage and provider retcode', async () => {
    const fetchImpl = createPreviewCodeFetch({
      liveResponse: { data: null, message: '活动已结束', retcode: -500007 },
    });
    const client = new GenshinPreviewCodeClient({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => now,
      memoryCacheTtlMs: 0,
    });

    const error = await client.queryLatest().catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(GenshinPreviewCodeError);
    expect(error).toMatchObject({ stage: 'live', status: 200, retcode: -500007 });
    expect((error as Error).message).toContain('retcode -500007（活动已结束）');
  });
});
