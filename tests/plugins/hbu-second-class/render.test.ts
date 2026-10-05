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
import { buildSecondClassCreditsView, collectRadarPoints, collectTranscriptRows, renderSecondClassCreditsHtml } from '../../../src/plugins/hbu-second-class/render.js';
import { buildSecondClassReauthReply, secondClassCaptchaImage } from '../../../src/plugins/hbu-second-class/index.js';

describe('二课 captcha and credit rendering', () => {
  it('converts a captcha data URL into a chat image fragment', () => {
    const encoded = Buffer.from('captcha-image').toString('base64');
    const image = secondClassCaptchaImage({ uuid: 'uuid', imageDataUrl: `data:image/png;base64,${encoded}` }) as unknown as { type: string; attrs: { source: Buffer; mime: string } };
    expect(image.type).toBe('image');
    expect(image.attrs.mime).toBe('image/png');
    expect(image.attrs.source.equals(Buffer.from('captcha-image'))).toBe(true);
  });

  it('builds an addressed chat reply with the captcha image and verification command', () => {
    const reply = buildSecondClassReauthReply('10001', {
      message: '请输入验证码。',
      captcha: { uuid: 'uuid', imageDataUrl: 'data:image/png;base64,Y2FwdGNoYQ==' },
      expiresAt: 310_000,
    }, 10_000) as unknown as Array<{ type: string; attrs: Record<string, unknown> }>;
    expect(reply.map((part) => part.type)).toEqual(['at', 'text', 'image', 'text']);
    expect(reply[0]?.attrs.id).toBe('10001');
    expect(reply[2]?.attrs.mime).toBe('image/png');
    expect(reply[3]?.attrs.content).toContain('5 分钟内回复：二课验证 <验证码>');
  });

  it('normalizes transcript and radar payloads for image rendering', () => {
    const data = {
      rows: [{ activityName: '志愿服务', semesterName: '2025-2026-2', categoryName: '社会实践', creditScore: 2 }],
      radar: [{ categoryName: '社会实践', actualCreditScore: 2 }, { categoryName: '创新创业', actualCreditScore: 3 }, { categoryName: '文体活动', actualCreditScore: 1 }],
    };
    expect(collectTranscriptRows(data)).toContainEqual(expect.objectContaining({ name: '志愿服务', credit: '2' }));
    expect(collectRadarPoints(data)).toEqual(expect.arrayContaining([
      { name: '社会实践', value: 2 }, { name: '创新创业', value: 3 }, { name: '文体活动', value: 1 },
    ]));
  });

  it('renders every nested 二课 credit category with points and recognized-credit targets', () => {
    const leaf = (categoryName: string, actualCredit: number, requiredCredit: number, actualCreditScore: number, requiredCreditScore: number) => ({
      categoryName,
      evaluationRule: 0,
      qualified: null,
      actualCredit,
      requiredCredit,
      actualCreditScore,
      requiredCreditScore,
      invalidCredit: 0,
      childList: null,
    });
    const data = {
      oneScore: 185.5,
      twoScore: 46.375,
      invalidScore: 0,
      creditCategoryDetailsList: [
        {
          ...leaf('必修Ⅰ', 173.5, 160, 43.375, 40),
          evaluationRule: 1,
          childList: [
            leaf('思想成长', 24, 40, 6, 10),
            leaf('社会实践', 16, 40, 4, 10),
            leaf('志愿公益', 57.5, 40, 14.375, 10),
            leaf('创新创业', 76, 40, 19, 10),
          ],
        },
        {
          ...leaf('选修', 12, 60, 3, 15),
          childList: [
            leaf('文体活动', 3, 0, 0.75, 0),
            leaf('工作履历', 0, 0, 0, 0),
            leaf('技能特长', 9, 0, 2.25, 0),
          ],
        },
        {
          ...leaf('必修Ⅱ', 0, 20, 0, 5),
          evaluationRule: 1,
          childList: [leaf('德育答辩', 0, 20, 0, 5)],
        },
      ],
    };

    const view = buildSecondClassCreditsView(data);
    expect(view).toMatchObject({ earnedPoints: 185.5, earnedCredits: 46.375, invalidPoints: 0 });
    expect(view.categories.flatMap((category) => category.children.map((child) => child.name))).toEqual([
      '思想成长', '社会实践', '志愿公益', '创新创业', '文体活动', '工作履历', '技能特长', '德育答辩',
    ]);
    expect(view.categories[0]).toMatchObject({ name: '必修Ⅰ', earnedCredits: 43.375, requiredCredits: 40 });

    const html = renderSecondClassCreditsHtml(view);
    expect(html).toContain('46.375');
    expect(html).toContain('43.375');
    expect(html).toContain('共 8 个细分项');
    expect(html).toContain('0 / 3 个要求组已达标');
    expect(html).toContain('2 / 4 个必修子项达标');
    for (const categoryName of ['思想成长', '社会实践', '志愿公益', '创新创业', '文体活动', '工作履历', '技能特长', '德育答辩']) {
      expect(html).toContain(categoryName);
    }
  });
});
