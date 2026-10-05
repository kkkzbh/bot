vi.mock('koishi', async () => {
  const koishi = (await import('node:module')).createRequire(import.meta.url)('koishi');
  const h = Object.assign((...args: unknown[]) => koishi.h(...args), koishi.h, {
    image: (source: Buffer, mime: string) => ({ type: 'image', attrs: { source, mime }, children: [] }),
    text: (content: string) => ({ type: 'text', attrs: { content }, children: [], toString: () => content }),
    at: (id: string) => ({ type: 'at', attrs: { id }, children: [], toString: () => `<at id="${id}"/>` }),
  });
  return { ...koishi, h };
});

import { describe, expect, it, vi } from 'vitest';
import { HbuSecondClassService } from '../../src/plugins/hbu-second-class/service.js';
import { apply as applySecondClass } from '../../src/plugins/hbu-second-class/index.js';
import { apply as applyZyh } from '../../src/plugins/zyh/index.js';
import { ZyhService } from '../../src/plugins/zyh/service.js';
import { createCampusModuleHarness, groupSession } from '../support/campus-command-fixture.js';

describe('campus command routing', () => {
  it('parses both module command surfaces and hands malformed codes to chat', async () => {
    const harness = createCampusModuleHarness();
    applyZyh(harness.ctx as never, {});
    applySecondClass(harness.ctx as never, {});
    const zyh = harness.ctx.zyh as ZyhService;
    const secondClass = harness.ctx.hbuSecondClass as HbuSecondClassService;
    const records = vi.spyOn(zyh, 'queryRecords').mockResolvedValue({ data: [], source: 'remote', fetchedAt: 0 } as never);
    const signAction = vi.spyOn(zyh, 'startSignAction').mockResolvedValue({ link: 'https://action.example/once', expiresAt: 300_000 });
    const transcript = vi.spyOn(secondClass, 'queryTranscript').mockRejectedValue(new Error('not rendered'));
    const reauthRequest = vi.spyOn(secondClass, 'beginReauth').mockRejectedValue(new Error('not requested'));
    const reauth = vi.spyOn(secondClass, 'completeReauth').mockResolvedValue(undefined as never);
    const sign = vi.spyOn(secondClass, 'signWithCode').mockResolvedValue({ message: '二课操作成功。' });
    const run = async (content: string) => {
      const next = vi.fn();
      await harness.handler(groupSession(content), next);
      return next.mock.calls.length ? null : harness.nativeFeatureChat.sendReply.mock.lastCall?.[1];
    };

    expect(await run('志愿记录 2')).toMatchObject({ commandId: 'records' });
    expect(records.mock.lastCall?.[1]).toBe(2);
    expect(await run('志愿汇确认 123456')).toMatchObject({ commandId: 'confirm', userText: '志愿汇确认 <确认码已隐藏>' });
    expect(harness.campusAuth.confirmBinding.mock.lastCall?.slice(1)).toEqual(['zyh', '123456']);
    expect(await run('志愿汇确认 12345')).toBeNull();
    expect(await run('志愿汇签到 123456')).toMatchObject({ commandId: 'sign_in' });
    expect(await run('志愿汇签退')).toMatchObject({ commandId: 'sign_out_help' });
    expect(await run('志愿汇签退 123456')).toMatchObject({ commandId: 'sign_out' });
    expect(signAction.mock.calls.map(call => call.slice(1))).toEqual([['sign_in', '123456'], ['sign_out', '123456']]);
    expect(await run('二课成绩单 2025-2026-2')).toMatchObject({ commandId: 'transcript' });
    expect(transcript.mock.lastCall?.[1]).toBe('2025-2026-2');
    expect(await run('二课确认 654321')).toMatchObject({ commandId: 'confirm', userText: '二课确认 <确认码已隐藏>' });
    expect(await run('二课确认 abcdef')).toBeNull();
    expect(await run('二课验证')).toMatchObject({ commandId: 'reauth_request' });
    expect(reauthRequest).toHaveBeenCalledOnce();
    expect(await run('二课验证 a1B2')).toMatchObject({ commandId: 'reauth_submit', userText: '二课验证 <验证码已隐藏>' });
    expect(reauth.mock.lastCall?.[1]).toBe('a1B2');
    expect(await run('二课验证 1234!')).toBeNull();
    expect(await run('二课签到 123456')).toMatchObject({ commandId: 'sign_in' });
    expect(await run('二课签退 123456')).toMatchObject({ commandId: 'sign_out' });
    expect(sign.mock.calls.map(call => call.slice(1))).toEqual([['sign_in', '123456'], ['sign_out', '123456']]);
  });
});
