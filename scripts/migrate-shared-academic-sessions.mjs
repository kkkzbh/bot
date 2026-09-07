#!/usr/bin/env node
import {execFileSync} from 'node:child_process';
import {loadOrCreateKek,decryptSelfContainedJson,encryptSelfContainedJson} from '../dist/plugins/shared/credential-crypto.js';

const [database,kekPath,mode] = process.argv.slice(2);
if(!database || !kekPath || !['--check','--apply'].includes(mode)) throw Error('Usage: migrate-shared-academic-sessions.mjs DATABASE KEK --check|--apply');
const kek=loadOrCreateKek(kekPath);
const changes=[];
for(const [table,column] of [['hbu_jw_session','cookieJarCipher'],['hbu_jw_bind_challenge','pendingCookieJarCipher']]){
 const records=JSON.parse(execFileSync('sqlite3',['-json','-readonly',database,`select *,${column} as cipher from ${table} where ${column} is not null and ${column} != ''`],{encoding:'utf8'}) || '[]');
 for(const row of records){
  const aad=`hbu-jw:cookie:v1:${row.ownerKey}`;
  const jar=decryptSelfContainedJson(row.cipher,aad,kek);
  if(jar.version===4)continue;
  if (table === 'hbu_jw_session' && row.status === 'expired' && !row.casSessionCipher && (jar.version === 1 || jar.version === undefined)) {
    changes.push({table,column,id:row.id,previous:row.cipher,expiredRow:row});
    continue;
  }
  if(jar.version!==3 || jar.webVpnSessionKey!==jar.studentId)throw Error(`Unexpected academic session contract table=${table} row=${row.id}`);
  const {webVpnSessionKey,...next}=jar;
  next.version=4;
  changes.push({table,column,id:row.id,previous:row.cipher,next:encryptSelfContainedJson(next,aad,kek)});
 }
}
if(mode==='--apply' && changes.length){
 const quote=s=>"'"+s.replaceAll("'","''")+"'";
 execFileSync('sqlite3',[database],{input:'BEGIN IMMEDIATE;\n'+changes.map(r=>r.expiredRow ? `DELETE FROM ${r.table} WHERE id=${Number(r.id)} AND ${r.column}=${quote(r.previous)};` : `UPDATE ${r.table} SET ${r.column}=${quote(r.next)} WHERE id=${Number(r.id)} AND ${r.column}=${quote(r.previous)};`).join('\n')+'\nCOMMIT;'});
}
console.log(JSON.stringify({mode,sessionRows:changes.filter(r=>!r.expiredRow).length,expiredRowsRemoved:changes.filter(r=>r.expiredRow).length}));
