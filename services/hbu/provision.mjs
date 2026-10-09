import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { HbuClient } from './hbu-client.mjs';

const listenHost = process.env.LISTEN_HOST ?? '127.0.0.1';
const listenPort = Number(process.env.LISTEN_PORT ?? '8788');
const credentialDirectory = process.env.CREDENTIALS_DIRECTORY;
const outputDirectory = process.env.HBU_CREDENTIAL_DIRECTORY;
if (!outputDirectory) throw new Error('HBU_CREDENTIAL_DIRECTORY is required');
const outputPath = path.join(outputDirectory, 'hbu-webvpn.cred');
const temporaryPath = `${outputPath}.new`;
let completed = false;

if (!credentialDirectory) throw new Error('CREDENTIALS_DIRECTORY is required');
const provisionToken = (await fs.readFile(path.join(credentialDirectory, 'provision-token'), 'utf8')).trim();
if (provisionToken.length < 32) throw new Error('Provision token is invalid');

const server = createServer(async (request, response) => {
  setHeaders(response);
  try {
    const url = new URL(request.url, 'http://localhost');
    if (request.method === 'GET' && url.pathname === '/') {
      send(response, 200, 'text/html; charset=utf-8', PROVISION_HTML);
      return;
    }
    if (request.method === 'GET' && url.pathname === '/provision.js') {
      send(response, 200, 'text/javascript; charset=utf-8', PROVISION_JS);
      return;
    }
    if (request.method === 'POST' && url.pathname === '/api/provision') {
      if (completed) throw new Error('凭据已经保存，请返回聊天');
      requireAuthorizedRequest(request, provisionToken);
      const body = await readJson(request);
      validateCredential(body);
      const result = await new HbuClient().login({ username: body.username, password: body.password });
      if (!result.success && !['NEED_TWO_STEP', 'NEED_TWO_STEP_TOTP', 'NEED_CONFIRM', 'CAPTCHA_FAILED'].includes(result.error)) {
        throw new Error(result.message || 'HBU 拒绝了该账号或密码');
      }
      await encryptCredential({ username: body.username, password: body.password });
      completed = true;
      sendJson(response, 200, { ok: true, message: '凭据已使用 TPM 加密保存，可以返回聊天' });
      return;
    }
    sendJson(response, 404, { ok: false, error: 'Not found' });
  } catch (error) {
    sendJson(response, 422, { ok: false, error: error.message });
  }
});

server.listen(listenPort, listenHost, () => {
  console.log(`Provisioning server listening on ${listenHost}:${listenPort}`);
});

function requireAuthorizedRequest(request, expectedToken) {
  if (request.headers['x-provision-token'] !== expectedToken) throw new Error('一次性配置链接无效');
  const host = request.headers.host;
  const origin = request.headers.origin;
  if (!host || !origin || new URL(origin).host !== host) throw new Error('请求来源无效');
}

function validateCredential(value) {
  if (typeof value.username !== 'string' || value.username.length < 2 || value.username.length > 128) {
    throw new Error('用户名格式不正确');
  }
  if (typeof value.password !== 'string' || value.password.length < 1 || value.password.length > 256) {
    throw new Error('密码格式不正确');
  }
}

async function encryptCredential(credential) {
  await fs.mkdir(outputDirectory, { recursive: true, mode: 0o700 });
  await fs.rm(temporaryPath, { force: true });
  const child = spawn('/usr/bin/systemd-creds', [
    'encrypt',
    '--with-key=tpm2',
    '--name=hbu-webvpn',
    '-',
    temporaryPath,
  ], { stdio: ['pipe', 'pipe', 'pipe'] });
  const stdout = [];
  const stderr = [];
  child.stdout.on('data', (chunk) => stdout.push(chunk));
  child.stderr.on('data', (chunk) => stderr.push(chunk));
  child.stdin.end(`${JSON.stringify(credential)}\n`);
  const exitCode = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  if (exitCode !== 0) {
    await fs.rm(temporaryPath, { force: true });
    throw new Error(`systemd-creds failed: ${Buffer.concat(stderr).toString('utf8').trim()}`);
  }
  await fs.chmod(temporaryPath, 0o600);
  await fs.rename(temporaryPath, outputPath);
}

async function readJson(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 16 * 1024) throw new Error('请求内容过大');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function sendJson(response, status, value) {
  send(response, status, 'application/json; charset=utf-8', JSON.stringify(value));
}

function send(response, status, contentType, value) {
  const body = Buffer.from(value);
  response.writeHead(status, {
    'content-type': contentType,
    'content-length': body.length,
    'cache-control': 'no-store',
  });
  response.end(body);
}

function setHeaders(response) {
  response.setHeader('content-security-policy', "default-src 'self'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  response.setHeader('referrer-policy', 'no-referrer');
  response.setHeader('x-content-type-options', 'nosniff');
  response.setHeader('x-frame-options', 'DENY');
}

const PROVISION_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>配置 HBU WebVPN</title>
<style>:root{font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;background:#eef3f9;color:#14243b}body{margin:0}main{width:min(100% - 28px,480px);margin:0 auto;padding:40px 0}section{background:white;border:1px solid #dfe7f0;border-radius:18px;padding:22px;box-shadow:0 8px 24px #1834520b}h1{font-size:24px;margin:0 0 8px}p{color:#687a91;line-height:1.55}input{width:100%;height:50px;box-sizing:border-box;border:1px solid #cdd9e7;border-radius:12px;padding:0 14px;font-size:17px;margin:7px 0}button{width:100%;height:50px;border:0;border-radius:12px;background:#1767c2;color:white;font-size:16px;font-weight:600;margin-top:12px}button:disabled{opacity:.55}.error{color:#b72c2c}.success{color:#16804b}</style></head>
<body><main><section><h1>连接 HBU WebVPN</h1><p>凭据通过 Tailnet HTTPS 发送到 km6，验证后使用 TPM 加密保存。密码不会写入日志。</p><form id="form"><input id="username" autocomplete="username" placeholder="HBU 用户名" required><input id="password" type="password" autocomplete="current-password" placeholder="HBU 密码" required><button id="submit" type="submit">验证并保存</button></form><p id="result"></p></section></main><script src="/provision.js"></script></body></html>`;

const PROVISION_JS = `const token=location.hash.slice(1);
const form=document.querySelector('#form');
const button=document.querySelector('#submit');
const result=document.querySelector('#result');
const username=document.querySelector('#username');
const password=document.querySelector('#password');
username.value=localStorage.getItem('hbu-username')??'';
username.addEventListener('input',()=>localStorage.setItem('hbu-username',username.value.trim()));
if(!token){
  result.textContent='配置链接缺少一次性令牌';
  result.className='error';
  button.disabled=true;
}
form.addEventListener('submit',async(event)=>{
  event.preventDefault();
  const normalizedUsername=username.value.trim();
  localStorage.setItem('hbu-username',normalizedUsername);
  button.disabled=true;
  result.textContent='正在验证并加密保存…';
  result.className='';
  try{
    const response=await fetch('/api/provision',{
      method:'POST',
      headers:{'content-type':'application/json','x-provision-token':token},
      body:JSON.stringify({username:normalizedUsername,password:password.value})
    });
    const data=await response.json();
    if(!response.ok||!data.ok)throw new Error(data.error||'保存失败');
    password.value='';
    form.remove();
    result.textContent=data.message;
    result.className='success';
    location.hash='';
  }catch(error){
    password.value='';
    result.textContent=error.message;
    result.className='error';
    button.disabled=false;
    password.focus();
  }
});`;
