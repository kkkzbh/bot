import { test } from 'vitest';
import assert from 'node:assert/strict';
import {SharedAcademicSession} from '../../../services/hbu/shared-academic.mjs';
test('switches the academic account while retaining the primary WebVPN identity',async()=>{
 let identity='20231202051',logins=0;
 const original=globalThis.fetch;
 globalThis.fetch=async(url,init)=>{assert.equal(new URL(url).hostname,'cas.hbu.edu.cn');assert.match(String(init.body),/service=/);return new Response('ST-valid');};
 const agent={phase:'connected',runExclusive:fn=>fn(),ensureSession:async()=>{},requestWithSession:async fn=>fn({requestResource:async target=>{
  if(target.pathname==='/login'){identity='20251202045';logins++;return {response:new Response('',{status:302})};}
  return {response:new Response(`<div class="profile-info-name">学号</div><div>${identity}</div>`)};
 }})};
 try{const shared=new SharedAcademicSession(agent);await shared.prepare('20251202045',[['CASTGC','test']]);await shared.verify('20251202045');await shared.prepare('20251202045',[['CASTGC','test']]);assert.equal(logins,1);}finally{globalThis.fetch=original;}
});
test('retries a transient identity gateway failure once and classifies a persistent failure',async()=>{
 let calls=0;
 const agent={requestWithSession:async fn=>fn({requestResource:async()=>({response:new Response('',{status:++calls===1?502:200})})})};
 const shared=new SharedAcademicSession(agent);
 await assert.rejects(shared.identity(),error=>error.code==='academic_identity_response_invalid');
 assert.equal(calls,2);
 calls=0;
 agent.requestWithSession=async fn=>fn({requestResource:async()=>{calls++;return {response:new Response('',{status:502})};}});
 await assert.rejects(shared.identity(),error=>error.code==='academic_upstream_unavailable'&&error.upstreamStatus===502&&error.retryable);
 assert.equal(calls,2);
});
test('retries and classifies identity transport failures without hiding other errors',async()=>{
 let calls=0;
 const agent={requestWithSession:async fn=>fn({requestResource:async()=>{calls++;throw Error('HBU request failed: timeout');}})};
 const shared=new SharedAcademicSession(agent);
 await assert.rejects(shared.identity(),error=>error.code==='academic_upstream_unavailable'&&error.stage==='academic_identity_transport'&&error.retryable);
 assert.equal(calls,2);
 agent.requestWithSession=async fn=>fn({requestResource:async()=>{throw Error('Resource target origin is not allowed');}});
 await assert.rejects(shared.identity(),/Resource target origin is not allowed/);
});

test('renews an expired academic session before requesting the protected identity page', async () => {
 const original = globalThis.fetch;
 let signedIn = false;
 const paths = [];
 globalThis.fetch = async () => new Response('ST-valid');
 const agent = {phase:'connected', runExclusive:fn=>fn(), ensureSession:async()=>{}, requestWithSession:async fn=>fn({requestResource:async target=>{
  paths.push(target.pathname);
  if (target.pathname === '/index.jsp') return {response:new Response(null,{status:302}), redirect:{kind:'logical_academic_redirect',location:'https://zhjw.hbu.cn/gotoLogin'}};
  if (target.pathname === '/login') {signedIn=true; return {response:new Response(null,{status:302})};}
  return {response:signedIn ? new Response('<div class="profile-info-name">学号</div><div>20231202051</div>') : new Response('',{status:500})};
 }})};
 try {
  await new SharedAcademicSession(agent).prepare('20231202051',[['CASTGC','test']]);
  assert.deepEqual(paths, ['/index.jsp','/login','/student/rollManagement/rollInfo/index']);
 } finally {globalThis.fetch=original;}
});

test('preserves an identity server failure as an upstream error without requesting login', async () => {
 const shared = new SharedAcademicSession({requestWithSession:async fn=>fn({requestResource:async()=>({response:new Response('',{status:500})})})});
 await assert.rejects(shared.identity(), error=>error.code==='academic_upstream_unavailable' && error.upstreamStatus===500 && error.stage==='academic_identity' && error.retryable && !error.message.includes('重新登录'));
});

test('does not issue a CAS ticket when the landing page fails or redirects unexpectedly', async () => {
 const original=globalThis.fetch;
 let tickets=0;
 globalThis.fetch=async()=>{tickets++;return new Response('ST-valid');};
 try {
  for(const status of [500,302]) {
   const agent={phase:'connected',runExclusive:fn=>fn(),ensureSession:async()=>{},requestWithSession:async fn=>fn({requestResource:async()=>({response:new Response('',{status}),redirect:{kind:'logical_academic_redirect',location:'https://zhjw.hbu.cn/other'}})})};
   await assert.rejects(new SharedAcademicSession(agent).prepare('20231202051',[['CASTGC','test']]),error=>error.code==='academic_upstream_unavailable' && error.stage==='academic_entry' && error.upstreamStatus===status);
  }
  assert.equal(tickets,0);
 } finally {globalThis.fetch=original;}
});


test('renews a login form response and rejects a different student after renewal', async () => {
 const original=globalThis.fetch;
 let loginCount=0;
 globalThis.fetch=async()=>new Response('ST-valid');
 const agent={phase:'connected',runExclusive:fn=>fn(),ensureSession:async()=>{},requestWithSession:async fn=>fn({requestResource:async target=>{
  if(target.pathname==='/index.jsp')return {response:new Response('<input name="password"><form action="/sigin">')};
  if(target.pathname==='/login'){loginCount++;return {response:new Response(null,{status:302})};}
  return {response:new Response('<div class="profile-info-name">学号</div><div>20251202045</div>')};
 }})};
 try {
  await assert.rejects(new SharedAcademicSession(agent).prepare('20231202051',[['CASTGC','test']]),error=>error.code==='academic_identity_mismatch');
  assert.equal(loginCount,1);
 } finally {globalThis.fetch=original;}
});
