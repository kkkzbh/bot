import '../../support/koishi-runtime-fixture.js';
import { describe, expect, it } from 'vitest';
import { diagnostic } from '../../../src/plugins/campus-auth-core/service.js';

describe('campus authentication diagnostics', () => {
  it('redacts credential, token, captcha, and bearer values from diagnostics', () => {
    const value = diagnostic(new Error('password=plain Authorization:auth-token token=api-token captcha=1234 Bearer bearer-token'));
    expect(value).not.toContain('plain');
    expect(value).not.toContain('auth-token');
    expect(value).not.toContain('api-token');
    expect(value).not.toContain('1234');
    expect(value).not.toContain('bearer-token');
  });
});
