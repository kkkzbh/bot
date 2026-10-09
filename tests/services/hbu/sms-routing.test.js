import { test } from 'vitest';
import assert from 'node:assert/strict';
import {routeSms,parseHbuSms} from '../../../services/hbu/sms-routing.mjs';
import {PrimaryWebVpnController} from '../../../services/hbu/primary-controller.mjs';

test('routes complete SMS by provider even while both providers await codes',async()=>{
 const received=[];
 const receiver=name=>({canIngestSmsMessage:()=>true,ingestSmsMessage:async()=>received.push(name)});
 await routeSms('【河北大学】来自WEBVPN:验证码：123456',receiver('webvpn'),receiver('cas'));
 await routeSms('【河北大学】来自智慧校园:统一身份认证验证码123456',receiver('webvpn'),receiver('cas'));
 await routeSms('【河北大学】验证码：654321，请勿泄露给他人。',receiver('webvpn'),receiver('cas'));
 assert.deepEqual(received,['webvpn','cas','webvpn']);
 assert.equal(parseHbuSms('123456'),null);
});

test('rejects unrelated, ambiguous and incomplete verification messages', async () => {
  for (const message of [
    '【其他学校】验证码：123456，请勿泄露给他人。',
    '【河北大学】验证码：123456，请用于修改密码。',
    'WEBVPN 智慧校园验证码 123456',
    'WEBVPN 验证码 123456 或 654321',
    'WEBVPN 验证码 12345',
  ]) assert.equal(parseHbuSms(message), null);
  const unavailable = { canIngestSmsMessage: () => false };
  await assert.rejects(
    routeSms('【河北大学】验证码：123456，请勿泄露给他人。', unavailable, unavailable),
    /当前没有等待中的短信验证/,
  );
});
test('primary WebVPN challenge accepts automated SMS',async()=>{
 let code;
 const primary={phase:'challenge',challenge:{type:'sms_code'},requestWithSession(){},submitSecondFactor:async v=>{code=v;}};
 const pool=new PrimaryWebVpnController(primary);
 assert.equal(pool.canIngestSmsMessage(),true);
 await pool.ingestSmsMessage('【河北大学】来自WEBVPN:验证码：123456');
 assert.equal(code,'123456');
});
