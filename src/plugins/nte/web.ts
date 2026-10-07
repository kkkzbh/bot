export interface NteBindPageOptions {
  token: string;
  apiBasePath: string;
  nonce: string;
}

const NONCE = /^[A-Za-z0-9+/_-]{16,128}={0,2}$/u;
const API_BASE = /^\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]+$/u;
const TOKEN = /^[A-Za-z0-9._~-]{16,256}$/u;

/** Serializes data for a non-executable JSON script block; `<`, `>`, `&` and line separators can never close or confuse the element. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll(' ', '\\u2028')
    .replaceAll(' ', '\\u2029');
}

export function renderNteBindPage(options: NteBindPageOptions): string {
  if (!NONCE.test(options.nonce)) throw new Error('NTE bind page nonce must be a base64 token of at least 16 characters');
  if (!API_BASE.test(options.apiBasePath) || options.apiBasePath.split('/').some(segment => segment === '.' || segment === '..')) {
    throw new Error('NTE bind page apiBasePath must be a same-origin absolute path');
  }
  if (!TOKEN.test(options.token)) throw new Error('NTE bind page token has an unexpected format');
  const config = scriptJson({ token: options.token, apiBasePath: options.apiBasePath });
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex, nofollow">
<meta name="color-scheme" content="dark">
<title>异环账号绑定</title>
<style nonce="${options.nonce}">${PAGE_CSS}</style>
</head>
<body>
<main class="shell">
  <header class="mast">
    <div class="stripe" aria-hidden="true"></div>
    <div class="mast-body">
      <p class="eyebrow"><span class="dot" aria-hidden="true"></span>NTE · 异环都市档案</p>
      <h1>绑定塔吉多账号</h1>
      <p class="lead">验证手机号，选择游戏角色，再回到 QQ 发送确认码。</p>
    </div>
  </header>

  <ol class="steps" aria-label="绑定进度">
    <li data-step="phone"><span>01</span>手机验证</li>
    <li data-step="role"><span>02</span>选择角色</li>
    <li data-step="confirm"><span>03</span>QQ 确认</li>
  </ol>

  <div id="notice" class="notice" role="alert" hidden></div>

  <section id="view-loading" class="panel" aria-live="polite">
    <p class="muted">正在读取绑定状态…</p>
  </section>

  <section id="view-phone" class="panel" hidden>
    <form id="phone-form" novalidate>
      <label for="phone">手机号</label>
      <div class="field">
        <span class="prefix" aria-hidden="true">+86</span>
        <input id="phone" name="phone" type="tel" inputmode="numeric" autocomplete="tel-national" maxlength="11" required aria-describedby="phone-hint" placeholder="11 位手机号">
      </div>
      <p id="phone-hint" class="hint">仅支持中国大陆手机号</p>
      <button id="sms-button" class="btn btn-ghost" type="submit">发送验证码</button>
    </form>
    <form id="login-form" novalidate hidden>
      <label for="sms-code">短信验证码</label>
      <div class="field">
        <input id="sms-code" name="smsCode" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="8" required aria-describedby="sms-hint" placeholder="短信中的数字验证码">
      </div>
      <p id="sms-hint" class="hint"></p>
      <button id="login-button" class="btn" type="submit">验证并登录</button>
    </form>
  </section>

  <section id="view-role" class="panel" hidden>
    <form id="role-form" novalidate>
      <fieldset>
        <legend>选择要绑定的游戏角色</legend>
        <div id="role-list" class="roles"></div>
      </fieldset>
      <button id="select-button" class="btn" type="submit" disabled>使用此角色</button>
    </form>
  </section>

  <section id="view-confirm" class="panel" hidden>
    <p class="label">回到 QQ 原会话，发送：</p>
    <p class="muted">请使用领取链接的 QQ 账号；在群聊中需先 @机器人。</p>
    <div class="code">
      <code id="confirm-command"></code>
      <button id="copy-button" class="btn btn-small" type="button">复制</button>
    </div>
    <p id="copy-status" class="hint" aria-live="polite"></p>
    <p class="muted" aria-live="polite" id="confirm-wait">确认后本页会显示绑定完成。</p>
  </section>

  <section id="view-awaiting" class="panel" hidden>
    <p class="label">角色已选择，等待 QQ 确认</p>
    <p class="muted">请用领取链接的 QQ 账号发送页面先前显示的“异环确认”指令，群聊中需 @机器人。如未记下确认码，请在 QQ 重新发送“异环绑定”获取新链接。</p>
  </section>

  <section id="view-done" class="panel panel-ok" hidden>
    <p class="big">绑定完成</p>
    <p class="muted">可以关闭本页，回到 QQ 使用异环功能。</p>
  </section>

  <section id="view-expired" class="panel panel-bad" hidden>
    <p class="big">链接已失效</p>
    <p class="muted">请回到 QQ 重新发送“异环绑定”获取新链接。</p>
  </section>

  <footer class="foot">
    <p id="expiry" aria-live="off"></p>
    <p>手机号和验证码仅用于本次登录，页面不会保存。</p>
  </footer>
</main>
<script type="application/json" id="nte-bind-config">${config}</script>
<script nonce="${options.nonce}">${PAGE_SCRIPT}</script>
</body>
</html>`;
}

const PAGE_SCRIPT = String.raw`(function () {
  'use strict';
  var config = JSON.parse(document.getElementById('nte-bind-config').textContent);
  var PHONE = /^1[3-9]\d{9}$/;
  var SMS = /^\d{4,8}$/;
  var RESEND_SECONDS = 60;
  var POLL_MS = 5000;
  var $ = function (id) { return document.getElementById(id); };
  var views = ['loading', 'phone', 'role', 'confirm', 'awaiting', 'done', 'expired'];
  var stepOf = { loading: 'phone', phone: 'phone', role: 'role', confirm: 'confirm', awaiting: 'confirm', done: 'confirm', expired: null };
  var state = { expiresAt: 0, view: 'loading', sentPhone: null, resendAt: 0, confirmCommand: null, busy: false, pollTimer: 0 };

  function show(view) {
    state.view = view;
    views.forEach(function (name) { $('view-' + name).hidden = name !== view; });
    var current = stepOf[view];
    var reached = true;
    document.querySelectorAll('.steps li').forEach(function (item) {
      var step = item.getAttribute('data-step');
      item.classList.toggle('is-current', step === current);
      item.classList.toggle('is-done', reached && step !== current && current !== null);
      if (step === current) reached = false;
      if (step === current) item.setAttribute('aria-current', 'step'); else item.removeAttribute('aria-current');
    });
    if (view === 'done' || view === 'expired') stopPolling();
    if (view === 'expired') { state.sentPhone = null; $('phone').value = ''; $('sms-code').value = ''; }
  }

  function notify(message) {
    var box = $('notice');
    box.textContent = message || '';
    box.hidden = !message;
  }

  function setBusy(button, busy, label) {
    state.busy = busy;
    if (busy) { button.dataset.label = button.textContent; button.textContent = label; }
    else if (button.dataset.label) { button.textContent = button.dataset.label; delete button.dataset.label; }
    button.disabled = busy;
    var form = button.form;
    if (form) form.setAttribute('aria-busy', busy ? 'true' : 'false');
    refreshControls();
  }

  function request(method, path, body) {
    var url = config.apiBasePath + path + (method === 'GET' ? '?token=' + encodeURIComponent(config.token) : '');
    var init = { method: method, credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } };
    if (body) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(Object.assign({ token: config.token }, body)); }
    return fetch(url, init).then(function (response) {
      return response.json().then(function (payload) {
        if (payload && payload.ok === true) return payload;
        throw new Error(payload && typeof payload.message === 'string' && payload.message ? payload.message : '请求失败（HTTP ' + response.status + '）');
      }, function () {
        throw new Error('服务暂时不可用（HTTP ' + response.status + '），请稍后重试');
      });
    }, function () {
      throw new Error('网络连接失败，请检查网络后重试');
    });
  }

  function applyState(data) {
    if (typeof data.expiresAt === 'number') state.expiresAt = data.expiresAt;
    tickExpiry();
    if (state.view === 'expired') return;
    switch (data.status) {
      case 'created': show('phone'); break;
      case 'role_selecting': renderRoles(Array.isArray(data.roles) ? data.roles : []); show('role'); break;
      case 'awaiting_confirmation': show(state.confirmCommand ? 'confirm' : 'awaiting'); startPolling(); break;
      case 'confirmed': show('done'); break;
      case 'expired': show('expired'); break;
      default: notify('绑定状态无法识别，请刷新页面重试');
    }
    refreshControls();
  }

  function loadState(quiet) {
    return request('GET', '/state').then(applyState, function (error) {
      if (!quiet) notify(error.message + '。刷新页面可重试。');
    });
  }

  function renderRoles(roles) {
    var list = $('role-list');
    var selected = (list.querySelector('input:checked') || {}).value;
    while (list.firstChild) list.removeChild(list.firstChild);
    if (!roles.length) {
      var empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = '该账号下没有可绑定的异环角色。';
      list.appendChild(empty);
      return;
    }
    roles.forEach(function (role, index) {
      var label = document.createElement('label');
      label.className = 'role';
      var input = document.createElement('input');
      input.type = 'radio';
      input.name = 'role';
      input.value = String(role.uid);
      input.checked = roles.length === 1 || input.value === selected;
      input.id = 'role-' + index;
      var name = document.createElement('span');
      name.className = 'role-name';
      name.textContent = role.nickname || '未命名角色';
      var meta = document.createElement('span');
      meta.className = 'role-meta';
      meta.textContent = 'UID ' + role.uid + (role.serverName ? ' · ' + role.serverName : '');
      label.appendChild(input);
      label.appendChild(name);
      label.appendChild(meta);
      list.appendChild(label);
    });
  }

  function refreshControls() {
    var now = Date.now();
    var waiting = state.resendAt > now;
    var sms = $('sms-button');
    if (!sms.dataset.label) {
      sms.disabled = state.busy || waiting;
      sms.textContent = waiting ? Math.ceil((state.resendAt - now) / 1000) + ' 秒后可重发' : (state.sentPhone ? '重新发送' : '发送验证码');
    }
    var login = $('login-button');
    if (!login.dataset.label) login.disabled = state.busy || !state.sentPhone;
    var select = $('select-button');
    if (!select.dataset.label) select.disabled = state.busy || !$('role-list').querySelector('input:checked');
  }

  function tickExpiry() {
    var line = $('expiry');
    if (state.view === 'done') { line.textContent = ''; return; }
    if (!state.expiresAt) return;
    var left = Math.max(0, Math.floor((state.expiresAt - Date.now()) / 1000));
    if (left === 0) {
      line.textContent = '链接已失效';
      if (state.view !== 'expired') show('expired');
      return;
    }
    var minutes = Math.floor(left / 60);
    var seconds = left % 60;
    line.textContent = '链接剩余有效时间 ' + minutes + ':' + (seconds < 10 ? '0' : '') + seconds;
  }

  function startPolling() {
    if (state.pollTimer) return;
    state.pollTimer = setInterval(function () { loadState(true); }, POLL_MS);
  }

  function stopPolling() {
    if (state.pollTimer) clearInterval(state.pollTimer);
    state.pollTimer = 0;
  }

  $('phone-form').addEventListener('submit', function (event) {
    event.preventDefault();
    if (state.busy || state.resendAt > Date.now()) return;
    var phone = $('phone').value.replace(/\s+/g, '');
    if (!PHONE.test(phone)) { notify('请输入 11 位中国大陆手机号'); $('phone').focus(); return; }
    notify('');
    var button = $('sms-button');
    setBusy(button, true, '发送中…');
    request('POST', '/sms', { phone: phone }).then(function () {
      state.sentPhone = phone;
      state.resendAt = Date.now() + RESEND_SECONDS * 1000;
      $('login-form').hidden = false;
      $('sms-hint').textContent = '验证码已发送至 ' + phone.slice(0, 3) + '****' + phone.slice(7);
      setBusy(button, false);
      $('sms-code').focus();
    }, function (error) {
      setBusy(button, false);
      notify(error.message);
      loadState(true);
    });
  });

  $('phone').addEventListener('input', function () {
    if (state.sentPhone && $('phone').value.replace(/\s+/g, '') !== state.sentPhone) {
      state.sentPhone = null;
      $('login-form').hidden = true;
      $('sms-code').value = '';
      refreshControls();
    }
  });

  $('login-form').addEventListener('submit', function (event) {
    event.preventDefault();
    if (state.busy || !state.sentPhone) return;
    var code = $('sms-code').value.trim();
    if (!SMS.test(code)) { notify('请输入短信中的数字验证码'); $('sms-code').focus(); return; }
    notify('');
    var button = $('login-button');
    setBusy(button, true, '验证中…');
    request('POST', '/login', { phone: state.sentPhone, smsCode: code }).then(function (data) {
      state.sentPhone = null;
      state.resendAt = 0;
      $('phone').value = '';
      $('sms-code').value = '';
      $('login-form').hidden = true;
      setBusy(button, false);
      applyState(data);
    }, function (error) {
      setBusy(button, false);
      notify(error.message);
      loadState(true);
    });
  });

  $('role-list').addEventListener('change', refreshControls);

  $('role-form').addEventListener('submit', function (event) {
    event.preventDefault();
    var checked = $('role-list').querySelector('input:checked');
    if (state.busy || !checked) return;
    notify('');
    var button = $('select-button');
    setBusy(button, true, '提交中…');
    request('POST', '/select', { roleId: checked.value }).then(function (data) {
      setBusy(button, false);
      if (typeof data.confirmCode !== 'string' || !/^\d{6}$/.test(data.confirmCode)) { notify('服务返回的确认码格式异常，请刷新页面重试'); return; }
      state.confirmCommand = '异环确认 ' + data.confirmCode;
      $('confirm-command').textContent = state.confirmCommand;
      show('confirm');
      startPolling();
    }, function (error) {
      setBusy(button, false);
      notify(error.message);
      loadState(true);
    });
  });

  $('copy-button').addEventListener('click', function () {
    var text = state.confirmCommand;
    if (!text) return;
    var status = $('copy-status');
    var fallback = function () {
      var range = document.createRange();
      range.selectNodeContents($('confirm-command'));
      var selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      var copied = false;
      try { copied = document.execCommand('copy'); } catch (error) { copied = false; }
      status.textContent = copied ? '已复制' : '无法自动复制，请长按选中后复制';
    };
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(function () { status.textContent = '已复制'; }, fallback);
    } else {
      fallback();
    }
  });

  setInterval(function () { tickExpiry(); refreshControls(); }, 1000);
  loadState(false);
})();`;

const PAGE_CSS = `
:root{--ink:#121317;--ink-2:#1b1d22;--ink-3:#2a2d34;--cream:#f1ead9;--cream-2:#faf6eb;--lime:#c9f23a;--lime-deep:#7fa60c;--muted:#6c6657;--bad:#c1441f;--ok:#4f7d00;font-family:"Noto Sans SC","Noto Sans CJK SC","PingFang SC","Microsoft YaHei",system-ui,sans-serif;color-scheme:dark}
*{box-sizing:border-box}
html,body{margin:0;min-height:100%;background:var(--ink)}
body{color:var(--ink);background:radial-gradient(circle at 15% 0%,rgba(201,242,58,.12),transparent 40%),var(--ink);padding:max(16px,env(safe-area-inset-top)) 16px 32px;display:flex;justify-content:center}
.shell{width:100%;max-width:520px;background:var(--cream);background-image:linear-gradient(rgba(18,19,23,.045) 1px,transparent 1px),linear-gradient(90deg,rgba(18,19,23,.045) 1px,transparent 1px);background-size:22px 22px;border-radius:24px;overflow:hidden;box-shadow:0 24px 60px rgba(0,0,0,.45)}
.mast{background:var(--ink-2);color:#f4eedf}
.stripe{height:8px;background:repeating-linear-gradient(135deg,var(--lime) 0 12px,var(--ink-2) 12px 24px)}
.mast-body{padding:22px 24px 24px}
.eyebrow{margin:0;display:flex;align-items:center;gap:8px;font-size:12px;letter-spacing:3px;font-weight:700;color:var(--lime)}
.dot{width:8px;height:8px;border-radius:50%;background:var(--lime);box-shadow:0 0 0 4px rgba(201,242,58,.18)}
h1{margin:10px 0 6px;font-size:28px;line-height:1.2;letter-spacing:1px}
.lead{margin:0;color:#bdb6a5;font-size:15px;line-height:1.6}
.steps{list-style:none;margin:18px 20px 0;padding:0;display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
.steps li{display:flex;flex-direction:column;gap:4px;padding:10px 12px;border:2px solid rgba(18,19,23,.18);border-radius:14px;font-size:13px;font-weight:700;color:var(--muted);background:rgba(255,255,255,.4)}
.steps li span{font-size:11px;letter-spacing:2px}
.steps li.is-current{border-color:var(--ink);color:var(--ink);background:var(--cream-2)}
.steps li.is-current span{color:var(--lime-deep)}
.steps li.is-done{border-color:var(--ink);background:var(--ink);color:var(--lime)}
.notice{margin:16px 20px 0;padding:12px 14px;border:2px solid var(--bad);border-radius:14px;background:#fbe6dc;color:#7a2a12;font-size:14px;line-height:1.5;font-weight:600}
.panel{margin:16px 20px 0;padding:20px;border:2px solid var(--ink);border-radius:18px;background:var(--cream-2)}
.panel-ok{border-color:var(--ok)}.panel-ok .big{color:var(--ok)}
.panel-bad{border-color:var(--bad)}.panel-bad .big{color:var(--bad)}
form+form{margin-top:20px;padding-top:20px;border-top:2px dashed rgba(18,19,23,.18)}
label,.label,legend{display:block;font-size:15px;font-weight:800;margin:0 0 8px;padding:0}
fieldset{border:0;margin:0;padding:0;min-width:0}
.field{display:flex;align-items:stretch;border:2px solid var(--ink);border-radius:14px;background:#fff;overflow:hidden}
.field:focus-within{box-shadow:0 0 0 4px rgba(201,242,58,.55)}
.prefix{display:flex;align-items:center;padding:0 12px;background:var(--ink);color:var(--lime);font-weight:800;font-size:15px}
input[type=tel],input[type=text]{flex:1;min-width:0;border:0;outline:0;padding:14px;font-size:18px;letter-spacing:1px;font-variant-numeric:tabular-nums;background:transparent;color:var(--ink)}
.hint{margin:8px 0 0;font-size:13px;color:var(--muted);min-height:1em}
.muted{margin:0;font-size:14px;color:var(--muted);line-height:1.6}
.big{margin:0 0 6px;font-size:24px;font-weight:900}
.btn{margin-top:16px;width:100%;min-height:50px;border:2px solid var(--ink);border-radius:14px;background:var(--lime);color:var(--ink);font:inherit;font-size:16px;font-weight:900;letter-spacing:1px;cursor:pointer;transition:transform .08s ease,background .15s ease}
.btn:hover:not(:disabled){background:#d7ff52}
.btn:active:not(:disabled){transform:translateY(1px)}
.btn:focus-visible{outline:3px solid var(--ink);outline-offset:3px}
.btn:disabled{cursor:not-allowed;background:#d9d1bd;color:#8a8370;border-color:#b5ac95}
.btn-ghost{background:var(--ink);color:var(--lime)}
.btn-ghost:hover:not(:disabled){background:#23262c}
.btn-small{margin:0;width:auto;min-height:44px;padding:0 18px;flex:none}
form[aria-busy=true] .btn{cursor:progress}
.roles{display:flex;flex-direction:column;gap:10px}
.role{display:grid;grid-template-columns:auto 1fr;grid-template-rows:auto auto;gap:2px 12px;align-items:center;margin:0;padding:12px 14px;border:2px solid rgba(18,19,23,.25);border-radius:14px;background:#fff;cursor:pointer;font-weight:400}
.role:has(input:checked){border-color:var(--ink);box-shadow:inset 0 0 0 2px var(--lime)}
.role input{grid-row:1 / span 2;width:20px;height:20px;accent-color:var(--ink);margin:0}
.role-name{font-size:16px;font-weight:800}
.role-meta{font-size:13px;color:var(--muted);font-variant-numeric:tabular-nums}
.code{display:flex;gap:10px;align-items:center;padding:10px 10px 10px 16px;border:2px solid var(--ink);border-radius:16px;background:var(--ink)}
.code code{flex:1;min-width:0;color:var(--lime);font-family:"JetBrains Mono","SFMono-Regular",Consolas,monospace;font-size:22px;font-weight:800;letter-spacing:1px;overflow-wrap:anywhere;user-select:all}
.foot{margin:18px 20px 22px;font-size:12px;color:var(--muted);line-height:1.6}
.foot p{margin:0}
#expiry{font-weight:800;color:var(--ink);font-variant-numeric:tabular-nums}
[hidden]{display:none!important}
@media (min-width:720px){body{padding-top:56px}.shell{max-width:560px}h1{font-size:32px}}
@media (prefers-reduced-motion:reduce){.btn{transition:none}}
`;
