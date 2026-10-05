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
import { HbuSecondClassService } from '../../../src/plugins/hbu-second-class/service.js';
import { apply as applySecondClass } from '../../../src/plugins/hbu-second-class/index.js';
import { createCampusModuleHarness, groupSession } from '../../support/campus-command-fixture.js';

describe('二课 command scope', () => {
  it('runs 二课签到 and 签退 in filtered groups and ignores other groups', async () => {
    const harness = createCampusModuleHarness();
    applySecondClass(harness.ctx as never, {});
    const signWithCode = vi.spyOn(harness.ctx.hbuSecondClass as HbuSecondClassService, 'signWithCode')
      .mockResolvedValue({ message: '二课操作成功。' });

    await harness.handler(groupSession('二课签到 123456'), async () => undefined);
    await harness.handler(groupSession('二课签退 123456'), async () => undefined);
    expect(signWithCode.mock.calls.map((call) => call.slice(1))).toEqual([
      ['sign_in', '123456'],
      ['sign_out', '123456'],
    ]);

    const next = vi.fn();
    await harness.handler(groupSession('二课签到 123456', '200'), next);
    expect(signWithCode).toHaveBeenCalledTimes(2);
    expect(harness.nativeFeatureChat.sendReply).toHaveBeenCalledTimes(2);
    expect(next).not.toHaveBeenCalled();
  });
});
