let csrfToken = '';
let vapidPublicKey = '';
let polling = null;
let renderedChallenge = '';
const returnTarget = readReturnTarget();
const academicReturnTarget = readReturnTarget('academicReturn');

const statusDot = document.querySelector('#status-dot');
const statusTitle = document.querySelector('#status-title');
const statusMessage = document.querySelector('#status-message');
const lastConnected = document.querySelector('#last-connected');
const webvpnLogin = document.querySelector('#webvpn-login');
const challenge = document.querySelector('#challenge');
const enableNotifications = document.querySelector('#enable-notifications');
const testNotification = document.querySelector('#test-notification');
const notificationStatus = document.querySelector('#notification-status');
const installHint = document.querySelector('#install-hint');
const academicStatusDot = document.querySelector('#academic-status-dot');
const academicStatusTitle = document.querySelector('#academic-status-title');
const academicStatusMessage = document.querySelector('#academic-status-message');
const academicDetails = document.querySelector('#academic-details');
const academicLogin = document.querySelector('#academic-login');
const academicResend = document.querySelector('#academic-resend');
const academicManualCode = document.querySelector('#academic-manual-code');
const academicCode = document.querySelector('#academic-code');
const academicSubmitCode = document.querySelector('#academic-submit-code');
const academicShortcut = document.querySelector('#academic-shortcut');
const academicFeedback = document.querySelector('#academic-feedback');

async function refresh() {
  try {
    const response = await fetch('/api/status', { cache: 'no-store' });
    const status = await response.json();
    csrfToken = status.csrfToken;
    vapidPublicKey = status.vapidPublicKey;
    render(status);
    renderAcademic(status.academic);
  } catch (error) {
    statusDot.className = 'status-dot error';
    statusTitle.textContent = '无法连接 km6';
    statusMessage.textContent = error.message;
  }
}

function renderAcademic(status) {
  if (!status) return;
  academicStatusDot.className = `status-dot ${status.phase}`;
  academicStatusTitle.textContent = {
    ready: '教务已登录',
    idle: '需要登录 CAS',
    sending: '正在发送验证码',
    awaiting_sms: '等待短信回传',
    validating_sms: '正在校验短信',
    authenticating_cas: '正在登录 CAS',
    opening_academic: '正在打开教务',
    error: '教务登录失败',
    starting: '正在检查教务',
  }[status.phase] ?? status.phase;
  academicStatusMessage.textContent = status.message;
  const details = [];
  if (status.academic?.title) details.push(`页面：${status.academic.title}`);
  if (status.authenticatedAt) details.push(`登录：${new Date(status.authenticatedAt).toLocaleString()}`);
  if (status.recognition) details.push(`本机识别：${status.recognition.expression}`);
  academicDetails.textContent = details.join(' · ');

  const busy = ['sending', 'validating_sms', 'authenticating_cas', 'opening_academic'].includes(status.phase);
  academicLogin.disabled = busy || status.phase === 'awaiting_sms';
  academicLogin.textContent = status.phase === 'ready'
    ? '检查并复用教务登录态'
    : busy ? '登录处理中…' : status.phase === 'awaiting_sms' ? '验证码已发送' : '登录 CAS 并打开教务';
  const waiting = status.phase === 'awaiting_sms';
  academicManualCode.classList.toggle('hidden', !waiting);
  academicResend.classList.toggle('hidden', !waiting);
  if (waiting) {
    const remaining = Math.max(0, Math.ceil((new Date(status.resendAvailableAt).getTime() - Date.now()) / 1000));
    academicResend.disabled = remaining > 0;
    academicResend.textContent = remaining > 0 ? `${remaining} 秒后可重新发送` : '重新发送验证码';
  }
  if (status.phase === 'ready' && academicReturnTarget) {
    clearInterval(polling);
    window.location.replace(academicReturnTarget);
  }
}

function render(status) {
  statusDot.className = `status-dot ${status.phase}`;
  statusTitle.textContent = {
    connected: '已连接',
    challenge: '需要验证',
    verification_required: '需要重新验证',
    error: '发生错误',
    connecting: '正在登录',
    starting: '正在启动',
  }[status.phase] ?? status.phase;
  statusMessage.textContent = status.message;
  webvpnLogin.classList.toggle('hidden', !['verification_required', 'error'].includes(status.phase));
  lastConnected.textContent = status.lastConnectedAt
    ? `最近连接：${new Date(status.lastConnectedAt).toLocaleString()}`
    : '';
  testNotification.classList.toggle('hidden', !status.pushConfigured);
  const challengeKey = JSON.stringify(status.challenge ?? null);
  if (challengeKey !== renderedChallenge) {
    renderedChallenge = challengeKey;
    renderChallenge(status.challenge);
  }
  if (status.phase === 'connected' && returnTarget) {
    clearInterval(polling);
    window.location.replace(returnTarget);
  }
}

function readReturnTarget(parameter = 'return') {
  const value = new URLSearchParams(window.location.search).get(parameter);
  if (!value || !URL.canParse(value)) return null;
  const target = new URL(value);
  if (target.protocol !== 'https:'
    || target.hostname !== window.location.hostname
    || target.port !== '8443'
    || target.pathname !== '/'
    || target.search
    || target.hash) return null;
  return target.href;
}

function renderChallenge(current) {
  challenge.replaceChildren();
  challenge.classList.toggle('hidden', !current);
  if (!current) return;

  const heading = document.createElement('h2');
  heading.textContent = '完成安全验证';
  challenge.append(heading);

  if (current.type === 'captcha') {
    const image = document.createElement('img');
    image.className = 'captcha-image';
    image.alt = 'HBU 图片验证码';
    image.src = `/api/challenge/captcha-image?t=${Date.now()}`;
    const input = codeInput('输入图片中的字符', 'text');
    challenge.append(image, input, actionButton('提交验证码', () => mutate('/api/challenge/captcha', { code: input.value })));
  } else if (current.type === 'sms') {
    const text = document.createElement('p');
    text.textContent = `验证手机号：${current.phone ?? '已绑定手机号'}`;
    challenge.append(text, actionButton('获取短信验证码', () => mutate('/api/challenge/sms/start')));
  } else if (current.type === 'sms_slider') {
    challenge.append(createSlider(current.slider));
  } else if (current.type === 'sms_code') {
    const input = codeInput('六位验证码', 'numeric');
    input.autocomplete = 'one-time-code';
    input.maxLength = 6;
    const resend = actionButton('重新发送验证码', () => mutate('/api/challenge/sms/start'));
    resend.classList.add('secondary');
    challenge.append(
      input,
      actionButton('继续登录', () => mutate('/api/challenge/code', { code: input.value })),
      resend,
    );
  } else if (current.type === 'totp') {
    const input = codeInput('六位验证码', 'numeric');
    input.autocomplete = 'one-time-code';
    input.maxLength = 6;
    challenge.append(input, actionButton('继续登录', () => mutate('/api/challenge/code', { code: input.value })));
  } else if (current.type === 'confirm') {
    const text = document.createElement('p');
    text.textContent = '继续登录会结束该账号现有的其他 WebVPN 会话。';
    challenge.append(text, actionButton('确认继续登录', () => mutate('/api/challenge/confirm')));
  }
}

function codeInput(placeholder, inputMode) {
  const input = document.createElement('input');
  input.placeholder = placeholder;
  input.inputMode = inputMode;
  input.autocapitalize = 'off';
  input.spellcheck = false;
  return input;
}

function actionButton(label, handler) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.addEventListener('click', async () => {
    button.disabled = true;
    try { await handler(); }
    catch (error) { showChallengeError(error.message); }
    finally { button.disabled = false; }
  });
  return button;
}

function createSlider(data) {
  const wrap = document.createElement('div');
  wrap.className = 'slider-wrap';
  wrap.innerHTML = `
    <div class="slider-image">
      <img class="background" alt="滑块验证码背景">
      <img class="piece" alt="滑块拼图">
    </div>
    <div class="slider-track">
      <span>向右拖动滑块</span>
      <div class="slider-thumb">››</div>
    </div>`;
  const background = wrap.querySelector('.background');
  const piece = wrap.querySelector('.piece');
  const track = wrap.querySelector('.slider-track');
  const thumb = wrap.querySelector('.slider-thumb');
  const trackLabel = track.querySelector('span');
  background.src = data.background;
  piece.src = data.piece;
  piece.style.top = `${data.top}px`;

  let active = false;
  let submitting = false;
  let startX = 0;
  let startTime = 0;
  let width = 0;
  let locations = [];
  const point = (event) => ({ x: event.pageX, y: event.pageY });

  thumb.addEventListener('pointerdown', (event) => {
    if (submitting) return;
    active = true;
    startX = event.pageX;
    startTime = Date.now();
    locations = [point(event)];
    thumb.setPointerCapture(event.pointerId);
  });
  thumb.addEventListener('pointermove', (event) => {
    if (!active) return;
    width = Math.max(0, Math.min(240, event.pageX - startX));
    thumb.style.transform = `translateX(${width}px)`;
    piece.style.transform = `translateX(${width}px)`;
    if (locations.length < 511) locations.push(point(event));
  });
  thumb.addEventListener('pointerup', async (event) => {
    if (!active || submitting) return;
    active = false;
    submitting = true;
    locations.push(point(event));
    thumb.style.pointerEvents = 'none';
    trackLabel.textContent = '正在验证…';
    try {
      await mutate('/api/challenge/sms/slider', {
        width,
        elapsedMs: Date.now() - startTime,
        locations,
      });
    } catch (error) {
      renderedChallenge = '';
      await refresh();
      showChallengeError(error.message);
    } finally {
      submitting = false;
      thumb.style.pointerEvents = '';
    }
  });
  thumb.addEventListener('pointercancel', () => {
    if (!active || submitting) return;
    active = false;
    width = 0;
    locations = [];
    thumb.style.transform = '';
    piece.style.transform = '';
    trackLabel.textContent = '向右拖动滑块';
  });
  return wrap;
}

function showChallengeError(message) {
  let error = challenge.querySelector('.error-text');
  if (!error) {
    error = document.createElement('p');
    error.className = 'error-text';
    challenge.append(error);
  }
  error.textContent = message;
}

async function mutate(path, body = {}) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(result.error ?? '请求失败');
  renderedChallenge = '';
  render(result.status);
  if (result.academic) renderAcademic(result.academic);
  return result;
}

webvpnLogin.addEventListener('click', async () => {
  webvpnLogin.disabled = true;
  try { await mutate('/api/webvpn/login'); }
  catch (error) { statusMessage.textContent = error.message; }
  finally { webvpnLogin.disabled = false; }
});

academicLogin.addEventListener('click', () => runAcademicAction(
  academicLogin,
  '正在检查 CAS session；需要时会自动识别图片并发送短信…',
  () => mutate('/api/academic/login'),
));

academicResend.addEventListener('click', () => runAcademicAction(
  academicResend,
  '正在重新识别图片并发送验证码…',
  () => mutate('/api/academic/resend'),
));

academicSubmitCode.addEventListener('click', () => runAcademicAction(
  academicSubmitCode,
  '正在提交验证码并打开教务系统…',
  () => mutate('/api/academic/code', { code: academicCode.value.trim() }),
));

academicShortcut.addEventListener('click', () => runAcademicAction(
  academicShortcut,
  '正在准备 iPhone 回调地址…',
  async () => {
    const result = await mutate('/api/academic/callback-url');
    await navigator.clipboard.writeText(result.callbackUrl);
    academicFeedback.textContent = '回调地址已复制。快捷指令中使用“获取 URL 内容”，方法 POST，请求正文 JSON，message = 快捷指令输入的内容。';
    window.location.href = 'shortcuts://';
  },
));

async function runAcademicAction(button, pendingMessage, action) {
  button.disabled = true;
  academicFeedback.textContent = pendingMessage;
  try {
    await action();
    if (!academicFeedback.textContent.startsWith('回调地址已复制')) {
      academicFeedback.textContent = '操作已提交，页面状态会自动更新。';
    }
  } catch (error) {
    academicFeedback.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

enableNotifications.addEventListener('click', async () => {
  try {
    if (!window.matchMedia('(display-mode: standalone)').matches) {
      throw new Error('请先添加到主屏幕，然后从主屏幕图标打开');
    }
    const registration = await navigator.serviceWorker.register('/sw.js');
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') throw new Error('通知权限未允许');
    const subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: base64UrlToBytes(vapidPublicKey),
    });
    await mutate('/api/push/subscribe', { subscription: subscription.toJSON() });
    notificationStatus.textContent = '通知已启用';
    testNotification.classList.remove('hidden');
  } catch (error) {
    notificationStatus.textContent = error.message;
  }
});

testNotification.addEventListener('click', async () => {
  try {
    await mutate('/api/push/test');
    notificationStatus.textContent = '测试通知已发送';
  } catch (error) {
    notificationStatus.textContent = error.message;
  }
});

function base64UrlToBytes(value) {
  const padding = '='.repeat((4 - value.length % 4) % 4);
  const raw = atob((value + padding).replaceAll('-', '+').replaceAll('_', '/'));
  return Uint8Array.from(raw, (character) => character.charCodeAt(0));
}

if (!window.matchMedia('(display-mode: standalone)').matches) {
  installHint.classList.remove('hidden');
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
refresh();
polling = setInterval(refresh, 5000);
