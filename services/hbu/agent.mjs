import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';

const CHECK_INTERVAL_MS = 5 * 60 * 1000;
const CHALLENGE_TTL_MS = 10 * 60 * 1000;

function maskPhone(phone) {
  if (typeof phone !== 'string' || phone.length < 7) return '已绑定手机号';
  return `${phone.slice(0, 3)}****${phone.slice(-4)}`;
}

export class WebVpnSessionUnavailableError extends Error {
  constructor(message = 'HBU WebVPN session is not connected', code = 'webvpn_unavailable', details = {}) {
    super(message);
    this.name = 'WebVpnSessionUnavailableError';
    this.code = code;
    this.challenge = details.challenge ?? null;
  }
}

export class WebVpnAgent extends EventEmitter {
  constructor({
    client,
    notifier,
    credentials,
    checkIntervalMs = CHECK_INTERVAL_MS,
    maintainSession = true,
    smsSliderSolver = null,
    now = Date.now,
  }) {
    super();
    this.client = client;
    this.notifier = notifier;
    this.credentials = credentials;
    this.checkIntervalMs = checkIntervalMs;
    this.maintainSession = maintainSession;
    this.smsSliderSolver = smsSliderSolver;
    this.now = now;
    this.phase = 'starting';
    this.challenge = null;
    this.message = '正在启动';
    this.lastConnectedAt = null;
    this.lastCheckAt = null;
    this.slider = null;
    this.timer = null;
    this.operation = Promise.resolve();
    this.recoveryGeneration = 0;
  }

  async start() {
    await this.runExclusive(() => this.ensureSession());
    if (!this.maintainSession) return;
    this.timer = setInterval(() => {
      const check = () => this.runExclusive(() => this.ensureSession());
      this.coordinator.exclusive(check).catch((error) => this.fail(error));
    }, this.checkIntervalMs);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  publicStatus() {
    this.expireChallenge();
    return {
      phase: this.phase,
      message: this.message,
      challenge: this.publicChallenge(),
      lastConnectedAt: this.lastConnectedAt,
      lastCheckAt: this.lastCheckAt,
      pushConfigured: this.notifier.subscriptions.length > 0,
    };
  }

  publicChallenge() {
    if (!this.challenge) return null;
    if (this.challenge.type !== 'sms_slider') return this.challenge;
    return {
      type: 'sms_slider',
      id: this.challenge.id,
      slider: {
        background: `/api/challenge/sms/background?id=${this.challenge.id}`,
        piece: `/api/challenge/sms/piece?id=${this.challenge.id}`,
        top: this.slider.top,
      },
    };
  }

  expireChallenge(now = this.now()) {
    if (this.phase !== 'challenge' || !this.challenge?.createdAt) return false;
    if (now - this.challenge.createdAt <= CHALLENGE_TTL_MS) return false;
    this.challenge = null;
    this.slider = null;
    this.phase = 'verification_required';
    this.message = '验证已超时，自动重试已暂停，请手动重新登录 WebVPN';
    this.emit('change', this.publicStatus());
    return true;
  }

  async ensureSession() {
    this.expireChallenge();
    switch (this.phase) {
      case 'challenge':
      case 'verification_required':
        return;
      case 'starting':
      case 'connected':
      case 'error':
        break;
      default:
        throw new Error(`Cannot maintain WebVPN session during ${this.phase}`);
    }
    this.lastCheckAt = new Date(this.now()).toISOString();
    if (await this.hasUsableSession()) {
      this.setConnected();
      return;
    }
    await this.client.clearCookies();
    await this.attemptPrimaryLogin();
  }

  async requestWithSession(request, isSessionExpired) {
    if (typeof request !== 'function' || typeof isSessionExpired !== 'function') {
      throw new TypeError('Session request and expiry classifier must be functions');
    }
    if (this.phase !== 'connected') throw this.sessionUnavailableError();

    const observedRecoveryGeneration = this.recoveryGeneration;
    let result = await request(this.client);
    if (!isSessionExpired(result)) return result;

    await this.runExclusive(async () => {
      if (this.recoveryGeneration !== observedRecoveryGeneration || this.phase !== 'connected') return;
      this.emit('recovery', { stage: 'started' });
      try {
        await this.client.clearCookies();
        await this.attemptPrimaryLogin();
        if (this.phase === 'connected') {
          this.recoveryGeneration += 1;
          this.emit('recovery', { stage: 'succeeded' });
        } else {
          this.emit('recovery', { stage: 'interaction_required', challenge: this.challenge?.type ?? null });
        }
      } catch (error) {
        this.fail(error);
        this.emit('recovery', { stage: 'failed', message: error.message });
        throw new WebVpnSessionUnavailableError(error.message);
      }
    });
    if (this.phase !== 'connected') throw this.sessionUnavailableError();

    result = await request(this.client);
    if (isSessionExpired(result)) {
      throw new WebVpnSessionUnavailableError(
        'HBU WebVPN resource session remained expired after forced login',
        'webvpn_session_expired',
      );
    }
    return result;
  }

  sessionUnavailableError() {
    if (this.phase === 'challenge' || this.phase === 'verification_required') {
      return new WebVpnSessionUnavailableError(
        this.message,
        'webvpn_interaction_required',
        { challenge: this.phase === 'verification_required' ? 'expired' : this.challenge.type },
      );
    }
    return new WebVpnSessionUnavailableError(this.message);
  }

  restartLogin() {
    return this.runExclusive(async () => {
      this.expireChallenge();
      if (!['verification_required', 'error'].includes(this.phase)) {
        throw new Error('当前无需重新登录，请完成正在进行的验证');
      }
      await this.client.clearCookies();
      await this.attemptPrimaryLogin();
    });
  }

  async submitCaptcha(code) {
    if (this.challenge?.type !== 'captcha') throw new Error('No image captcha is pending');
    if (!/^[A-Za-z0-9]{3,12}$/.test(code)) throw new Error('验证码格式不正确');
    return this.runExclusive(() => this.attemptPrimaryLogin(code, true));
  }

  async beginSmsChallenge() {
    if (!['sms', 'sms_code'].includes(this.challenge?.type)) {
      throw new Error('No SMS challenge is pending');
    }
    return this.runExclusive(async () => {
      this.slider = await this.client.loadSmsSlider();
      this.setChallenge('sms_slider', '请完成滑块验证以发送短信', {
        slider: this.slider,
      }, false);
    });
  }

  async submitSmsSlider(payload) {
    if (this.challenge?.type !== 'sms_slider') throw new Error('No SMS slider is pending');
    this.validateSliderPayload(payload);
    return this.runExclusive(async () => {
      const verified = await this.client.verifySmsSlider(payload);
      if (!verified.success) {
        this.slider = await this.client.loadSmsSlider();
        this.setChallenge('sms_slider', verified.message || '滑块验证失败，请重试', {
          slider: this.slider,
        }, false);
        return;
      }
      const requestedAt = this.now();
      const sent = await this.client.sendSms();
      if (!sent.success) throw new Error(sent.message || '短信发送失败');
      this.setChallenge('sms_code', '短信已发送，请输入六位验证码', {
        phone: maskPhone(this.client.phone),
        requestedAt,
        sentAt: new Date(this.now()).toISOString(),
      }, false);
    });
  }

  async submitSecondFactor(code) {
    if (!/^\d{6}$/.test(code)) throw new Error('请输入六位验证码');
    return this.runExclusive(async () => {
      this.expireChallenge();
      if (this.phase !== 'challenge' || !['sms_code', 'totp'].includes(this.challenge.type)) {
        throw new Error('No second-factor challenge is pending');
      }
      const result = await this.client.submitSecondFactor(code);
      if (!result.success) throw new Error(result.message || '动态验证码验证失败');
      await this.finishLogin();
    });
  }

  async confirmExistingLogin() {
    if (this.challenge?.type !== 'confirm') throw new Error('No login confirmation is pending');
    return this.runExclusive(async () => {
      const result = await this.client.confirmExistingLogin();
      if (!result.success) throw new Error(result.message || result.url || '登录确认失败');
      await this.finishLogin();
    });
  }

  async attemptPrimaryLogin(captcha = '', reusePage = false) {
    this.phase = 'connecting';
    this.message = '正在登录 HBU WebVPN';
    this.challenge = null;
    this.emit('change', this.publicStatus());

    const result = await this.client.login({
      username: this.credentials.username,
      password: this.credentials.password,
      captcha,
      reusePage,
    });
    if (result.success) {
      await this.finishLogin();
      return;
    }

    switch (result.error) {
      case 'CAPTCHA_FAILED':
      case 'TOO_MANY_ATTEMPTS':
      case 'IP_FORBIDDEN':
        this.setChallenge('captcha', result.message || '请输入图片验证码');
        break;
      case 'NEED_TWO_STEP':
        if (this.smsSliderSolver) await this.automateSmsChallenge(result.phone);
        else this.setChallenge('sms', '需要短信双重验证', { phone: maskPhone(result.phone) });
        break;
      case 'NEED_TWO_STEP_TOTP':
        this.setChallenge('totp', '请输入六位动态口令');
        break;
      case 'NEED_CONFIRM':
        this.setChallenge('confirm', '该账号已在其他位置登录，需要确认继续');
        break;
      default:
        throw new Error(result.message || `HBU login failed: ${result.error || 'unknown error'}`);
    }
  }

  async automateSmsChallenge(phone) {
    try {
      this.message = '正在自动识别 WebVPN 短信滑块';
      this.emit('change', this.publicStatus());
      this.slider = await this.client.loadSmsSlider();
      const payload = await this.smsSliderSolver(this.slider);
      this.validateSliderPayload(payload);
      const verified = await this.client.verifySmsSlider(payload);
      if (!verified.success) throw new Error(verified.message || 'WebVPN 拒绝了自动滑块轨迹');
      const requestedAt = this.now();
      const sent = await this.client.sendSms();
      if (!sent.success) throw new Error(sent.message || '短信发送失败');
      this.setChallenge('sms_code', '短信已自动发送，等待 iPhone 快捷指令回传验证码', {
        requestedAt,
        phone: maskPhone(phone ?? this.client.phone),
        sentAt: new Date(this.now()).toISOString(),
      });
    } catch (error) {
      this.emit('warning', error);
      if (this.slider) {
        this.setChallenge('sms_slider', `自动识别滑块失败：${error.message}。请在控制页手动完成`, {
          slider: this.slider,
        });
      } else {
        this.setChallenge('sms', `自动发送短信失败：${error.message}。请在控制页重试`, {
          phone: maskPhone(phone),
        });
      }
    }
  }

  async finishLogin() {
    if (!(await this.hasUsableSession())) {
      throw new Error('HBU reported login success but did not create a usable session');
    }
    this.setConnected();
  }

  async hasUsableSession() {
    if (!(await this.client.checkSession())) return false;
    return this.client.checkResourceSession();
  }

  setConnected() {
    this.phase = 'connected';
    this.challenge = null;
    this.slider = null;
    this.message = 'HBU WebVPN 已连接';
    this.lastConnectedAt = new Date(this.now()).toISOString();
    this.emit('change', this.publicStatus());
  }

  setChallenge(type, message, details = {}, notify = true) {
    const previousType = this.challenge?.type;
    this.phase = 'challenge';
    this.message = message;
    this.challenge = { type, ...details, id: randomUUID(), createdAt: this.now() };
    this.emit('change', this.publicStatus());
    if (notify && previousType !== type) {
      this.notifier.notify({
        title: 'HBU WebVPN 需要验证',
        body: message,
        url: '/',
        tag: `hbu-${type}`,
      }).catch((error) => this.emit('warning', error));
    }
  }

  fail(error) {
    this.phase = 'error';
    this.challenge = null;
    this.message = error.message;
    this.emit('change', this.publicStatus());
    this.emit('warning', error);
  }

  validateSliderPayload(payload) {
    if (!Number.isFinite(payload.width) || payload.width < 0 || payload.width > 240) {
      throw new Error('Invalid slider distance');
    }
    if (!Number.isFinite(payload.elapsedMs) || payload.elapsedMs < 1 || payload.elapsedMs > 30_000) {
      throw new Error('Invalid slider duration');
    }
    if (!Array.isArray(payload.locations) || payload.locations.length < 2 || payload.locations.length > 512) {
      throw new Error('Invalid slider trajectory');
    }
    for (const point of payload.locations) {
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
        throw new Error('Invalid slider trajectory point');
      }
    }
  }

  runExclusive(operation) {
    const next = this.operation.then(operation, operation);
    this.operation = next.catch(() => {});
    return next;
  }
}
