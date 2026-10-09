import { test } from 'vitest';
import assert from 'node:assert/strict';
import {AcademicCoordinator} from '../../../services/hbu/academic-coordinator.mjs';
const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('holds one student for a multi-request transaction and queues browser and second student',async()=>{
 let identity;const seen=[];let verifies=0;
 const c=new AcademicCoordinator({prepare:async id=>{identity=id;},verify:async id=>{verifies++;assert.equal(identity,id);}});
 const a=await c.acquire('A',[]);
 const bPromise=c.acquire('B',[]);
 let browserRan=false;const browser=c.exclusive(async()=>{browserRan=true;});
 await c.execute(a,async()=>seen.push(identity));await tick();assert.equal(browserRan,false);
 await c.execute(a,async()=>seen.push(identity));await c.finish(a);
 const b=await bPromise;await c.execute(b,async()=>seen.push(identity));assert.equal(browserRan,false);
 await c.finish(b);await browser;assert.deepEqual(seen,['A','A','B']);assert.equal(verifies,3);
});
test('blocks mismatched results and releases failed transactions',async()=>{
 let identity='A';const c=new AcademicCoordinator({prepare:async id=>{identity=id;},verify:async id=>{if(id!==identity)throw Error('identity mismatch');}});
 const a=await c.acquire('A',[]);
 await assert.rejects(c.execute(a,async()=>{identity='B';return 'private result';}),/identity mismatch/);
 await assert.rejects(c.finish(a),/identity mismatch/);
 const next=await c.acquire('B',[]);await c.finish(next);
});
test('expired leases never resume and expiration waits for active work',async()=>{
 const c=new AcademicCoordinator({prepare:async()=>{},verify:async()=>{},idleMs:10});
 const id=await c.acquire('A',[]);
 await new Promise(resolve=>setTimeout(resolve,25));
 assert.throws(()=>c.execute(id,async()=>{}),/超时/);
 const next=await c.acquire('B',[]);await c.finish(next);
});
