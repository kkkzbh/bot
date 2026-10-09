import { parseHbuSms } from './sms-routing.mjs';

export class PrimaryWebVpnController {
  constructor(agent) { this.agent = agent; }
  publicStatus() { return this.agent.publicStatus(); }
  stop() { this.agent.stop(); }
  get phase() { return this.agent.phase; }
  get challenge() { return this.agent.challenge; }
  get slider() { return this.agent.slider; }
  get client() { return this.agent.client; }
  submitCaptcha(code) { return this.agent.submitCaptcha(code); }
  beginSmsChallenge() { return this.agent.beginSmsChallenge(); }
  submitSmsSlider(value) { return this.agent.submitSmsSlider(value); }
  submitSecondFactor(code) { return this.agent.submitSecondFactor(code); }
  confirmExistingLogin() { return this.agent.confirmExistingLogin(); }
  restartLogin() { return this.agent.restartLogin(); }
  canIngestSmsMessage() {
    this.agent.expireChallenge?.();
    return this.agent.phase === 'challenge' && this.agent.challenge?.type === 'sms_code';
  }
  ingestSmsMessage(message) {
    if (!this.canIngestSmsMessage()) throw new Error('当前没有等待中的主 WebVPN 短信验证');
    const sms = parseHbuSms(message);
    if (sms?.destination !== 'webvpn') throw new Error('请提交完整的河北大学 WebVPN 验证短信');
    return this.agent.submitSecondFactor(sms.code);
  }
}
