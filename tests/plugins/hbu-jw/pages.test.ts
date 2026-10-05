import './fixtures.js';
import { describe, expect, it } from 'vitest';
import { renderAutomationPage } from '../../../src/plugins/hbu-jw/web/automation-page.js';
import { renderBindPage } from '../../../src/plugins/hbu-jw/web/bind-page.js';

describe('hbu-jw automation page rendering', () => {
  it('builds the callback from a fragment token without asking for a phone number', () => {
    const html = renderAutomationPage({
      platform: 'ios',
      publicBaseUrl: 'https://jw.example',
      ingestPath: '/jw/automation/ingest',
    });

    expect(html).toContain("location.hash.slice(1)");
    expect(html).toContain('https://jw.example/jw/automation/ingest/');
    expect(html).toContain('新增字段 message');
    expect(html).toContain('打开快捷指令');
    expect(html).not.toContain('name="phone"');
    expect(html).not.toContain('name="mobile"');
    expect(html).not.toContain('19033190031');
  });

  it('renders the Android webhook instructions', () => {
    const html = renderAutomationPage({
      platform: 'android',
      publicBaseUrl: 'https://jw.example',
      ingestPath: '/jw/automation/ingest',
    });

    expect(html).toContain('SMS → Webhook');
    expect(html).toContain('后台运行权限');
    expect(html).toContain('完整短信正文变量');
  });
});

describe('hbu-jw bind page rendering', () => {
  it('renders a clear success page with close-page guidance and the confirm command', () => {
    const html = renderBindPage({
      backgroundImagePath: '/jw/bind/assets/campus-bg.jpg',
      qq: '1405359129',
      state: 'success',
      confirmCode: '123456',
    });

    expect(html).toContain('教务登录验证成功');
    expect(html).toContain('你可以直接关闭这个页面');
    expect(html).toContain('教务确认 123456');
    expect(html).toContain('data-copy-confirm-command');
    expect(html).toContain('data-copy-text="教务确认 123456"');
    expect(html).toContain('复制确认消息');
    expect(html).toContain('navigator.clipboard.writeText');
    expect(html).not.toContain('请输入教务系统密码');
  });

  it('keeps submitted form state after login failure except the password', () => {
    const html = renderBindPage({
      backgroundImagePath: '/jw/bind/assets/campus-bg.jpg',
      qq: '1405359129',
      token: 'bind-token',
      submitPath: '/jw/bind/submit',
      username: 'student-1',
      persistCredentialConsent: true,
      state: 'error',
      message: '账号或密码错误',
    });

    expect(html).toContain('账号或密码错误');
    expect(html).toContain('name="token" value="bind-token"');
    expect(html).toContain('name="username"');
    expect(html).toContain('value="student-1"');
    expect(html).toContain('value="1405359129" readonly');
    expect(html).toContain('name="persistCredentialConsent" value="yes" required checked');
    expect(html).toContain('仅用于教务登录态失效后的自动重新登录');
    expect(html).toContain('id="password"');
    expect(html).toContain('data-password-toggle');
    expect(html).toContain('aria-label="显示密码"');
    expect(html).not.toContain('name="password" value=');
  });

  it('renders a pending page without the credential form', () => {
    const html = renderBindPage({
      backgroundImagePath: '/jw/bind/assets/campus-bg.jpg',
      qq: '1405359129',
      token: 'bind-token',
      submitPath: '/jw/bind/submit',
      state: 'pending',
    });

    expect(html).toContain('正在验证统一认证账号');
    expect(html).toContain('window.location.reload');
    expect(html).not.toContain('<form class="form"');
    expect(html).not.toContain('请输入教务系统密码');
  });

  it('renders the CAS SMS challenge without asking for a phone number', () => {
    const html = renderBindPage({
      backgroundImagePath: '/jw/bind/assets/campus-bg.jpg',
      qq: '1405359129',
      token: 'bind-token',
      codePath: '/jw/bind/code',
      resendPath: '/jw/bind/resend',
      purpose: 'reauth',
      state: 'sms',
      maskedPhone: '139****9000',
      resendAvailableAt: 121_000,
    });

    expect(html).toContain('完成统一认证');
    expect(html).toContain('139****9000');
    expect(html).toContain('name="code"');
    expect(html).toContain('data-sms-submit');
    expect(html).toContain('验证码已提交');
    expect(html).toContain('data-ready-at="121000"');
    expect(html).not.toContain('name="mobile"');
    expect(html).not.toContain('name="phone"');
  });
});
