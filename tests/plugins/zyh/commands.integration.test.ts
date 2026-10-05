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
import { apply as applyZyh } from '../../../src/plugins/zyh/index.js';
import { ZyhService } from '../../../src/plugins/zyh/service.js';
import { createCampusModuleHarness, groupSession } from '../../support/campus-command-fixture.js';

describe('志愿汇 command scope', () => {
  it('runs 志愿汇签到 and 签退 in filtered groups and ignores other groups', async () => {
    const harness = createCampusModuleHarness();
    applyZyh(harness.ctx as never, {});
    const startSignAction = vi.spyOn(harness.ctx.zyh as ZyhService, 'startSignAction')
      .mockResolvedValue({ link: 'https://action.example/once', expiresAt: 300_000 });

    await harness.handler(groupSession('志愿汇签到 123456'), async () => undefined);
    await harness.handler(groupSession('志愿汇签退 123456'), async () => undefined);
    expect(startSignAction.mock.calls.map((call) => call.slice(1))).toEqual([
      ['sign_in', '123456'],
      ['sign_out', '123456'],
    ]);

    const next = vi.fn();
    await harness.handler(groupSession('志愿汇签退 123456', '200'), next);
    expect(startSignAction).toHaveBeenCalledTimes(2);
    expect(harness.nativeFeatureChat.sendReply).toHaveBeenCalledTimes(2);
    expect(next).not.toHaveBeenCalled();
  });
});
