import { describe, expect, it } from 'vitest';
import { isReplyChatPlatform } from '../../../../src/plugins/shared/session/reply-platform.js';

describe('reply chat platforms', () => {
  it('accepts QQ and console sandbox sessions only', () => {
    expect(isReplyChatPlatform('onebot')).toBe(true);
    expect(isReplyChatPlatform('sandbox:k2x9')).toBe(true);
    expect(isReplyChatPlatform('discord')).toBe(false);
    expect(isReplyChatPlatform('sandbox')).toBe(false);
    expect(isReplyChatPlatform(undefined)).toBe(false);
  });
});
