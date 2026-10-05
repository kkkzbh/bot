import { describe, expect, it } from 'vitest';
import { renderCampusBindPage } from '../../../src/plugins/campus-auth-core/bind-page.js';
import { renderCampusLocationActionPage } from '../../../src/plugins/campus-auth-core/action-page.js';

describe('campus binding and location pages', () => {
  it('keeps account state after failure while clearing secrets and stale captcha values', () => {
    const html = renderCampusBindPage({
      providerLabel: '志愿汇', qqUserId: '10001', token: 'one-time-token', submitPath: '/campus/bind/submit', state: 'form',
      message: '<账号验证失败>',
      selectedMethod: 'managed_credentials',
      submittedFields: {
        username: 'student<123>',
        password: 'fixture-password',
        captchaCode: 'expired-captcha',
        captchaUuid: 'tampered-uuid',
        persistConsent: 'yes',
      },
      methods: [
        {
          id: 'managed_credentials', label: '托管', description: '描述', fields: [
            { name: 'username', label: '账号', type: 'text', required: true },
            { name: 'password', label: '密码', type: 'password', required: true },
            { name: 'captchaCode', label: '验证码', type: 'captcha', required: true },
            { name: 'captchaUuid', label: '', type: 'hidden', value: 'fresh-server-uuid' },
            { name: 'persistConsent', label: '保存密码', type: 'checkbox', required: true },
          ],
        },
        { id: 'session_credentials', label: '单次登录', description: '描述', fields: [] },
      ],
    });
    expect(html).toContain('&lt;账号验证失败&gt;');
    expect(html).toContain('name="username" type="text" value="student&lt;123&gt;"');
    expect(html).toContain('name="method" value="managed_credentials" checked');
    expect(html).toContain('name="persistConsent" value="yes" required checked');
    expect(html).toContain('name="captchaUuid" value="fresh-server-uuid"');
    expect(html).not.toContain('fixture-password');
    expect(html).not.toContain('expired-captcha');
    expect(html).not.toContain('tampered-uuid');
  });

  it('renders a copy button on the verified binding page', () => {
    const html = renderCampusBindPage({
      providerLabel: '志愿汇', qqUserId: '10001', state: 'verified', confirmCommand: '志愿汇确认 123456',
    });
    expect(html).toContain('data-copy-confirm-command');
    expect(html).toContain('data-copy-text="志愿汇确认 123456"');
    expect(html).toContain('复制确认消息');
    expect(html).toContain('navigator.clipboard.writeText');
  });

  it('collects location through the browser API without exposing coordinate inputs', () => {
    const html = renderCampusLocationActionPage({
      providerLabel: '志愿汇',
      token: 'one-time-token',
      preparePath: '/campus/action/prepare',
      commitPath: '/campus/action/commit',
      state: 'locate',
    });
    expect(html).toContain('navigator.geolocation.getCurrentPosition');
    expect(html).toContain('enableHighAccuracy:true');
    expect(html).toContain('name="latitude"');
    expect(html).toContain('name="longitude"');
    expect(html).not.toContain('type="text" name="latitude"');
    expect(html).not.toContain('type="text" name="longitude"');
  });
});
