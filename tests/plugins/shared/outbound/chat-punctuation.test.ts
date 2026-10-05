import { describe, expect, it, vi } from 'vitest';

vi.mock('koishi', () => ({
  h: (...args: unknown[]) => args,
}));

import { casualizeChatPunctuation, sanitizeStructuredReplyText } from '../../../../src/plugins/shared/outbound/index.js';

describe('casual chat punctuation', () => {
  it('drops the closing full stop and turns sentence breaks into spaces', () => {
    expect(casualizeChatPunctuation('还在改旋律。有点困了。')).toBe('还在改旋律 有点困了');
    expect(casualizeChatPunctuation('嗯。')).toBe('嗯');
  });

  it('keeps tone marks and deliberate trailing dots', () => {
    expect(casualizeChatPunctuation('……是吗？')).toBe('……是吗？');
    expect(casualizeChatPunctuation('哈哈！')).toBe('哈哈！');
    expect(casualizeChatPunctuation('好吧。。')).toBe('好吧。。');
  });

  it('replaces commas after short clauses and keeps them after long ones', () => {
    expect(casualizeChatPunctuation('三个蛋，确实算豪华版了')).toBe('三个蛋 确实算豪华版了');
    expect(casualizeChatPunctuation('主唱最显眼但乐队不是靠一个人撑起来的，编曲也一样重要'))
      .toBe('主唱最显眼但乐队不是靠一个人撑起来的，编曲也一样重要');
  });

  it('handles each line independently', () => {
    expect(casualizeChatPunctuation('嗯。\n那就这样。')).toBe('嗯\n那就这样');
  });
});

describe('markdown table flattening', () => {
  it('rewrites table rows as labelled lines in blocks and messages', () => {
    const table = '初学者这样选：\n| 对比 | 电钢琴 | 原声钢琴 |\n|---|---|---|\n| 价格 | 几千元 | 更贵 |\n| 维护 | 不用调律 | 定期调律 |';
    const expected = '初学者这样选：\n价格：电钢琴 几千元；原声钢琴 更贵\n维护：电钢琴 不用调律；原声钢琴 定期调律';
    expect(sanitizeStructuredReplyText(table, 'structured_block')).toBe(expected);
    expect(sanitizeStructuredReplyText(table, 'message')).toBe(expected);
  });

  it('uses plain label and value for two-column tables', () => {
    expect(sanitizeStructuredReplyText('| 项 | 值 |\n| --- | --- |\n| 键数 | 88 |', 'structured_block')).toBe('键数：88');
  });
});
