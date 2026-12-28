import {test} from 'node:test';
import assert from 'node:assert/strict';
import {notificationSummary} from '../../erp-notification-counts.mjs';
import {receive} from '../../erp-maintenance-cron.mjs';
import {epoch} from './check.mjs';
test('internal projection rejects caller options and malformed responses, never starts a sync',async()=>{
 const env={ERP_CRON_START:new Date(epoch).toISOString()};
 const writes=[],reads=[];
 const store={get:async()=>null,list:async()=>new Map(),put:async k=>writes.push(k)};
 env.PRODUCTION_SCHEDULE_GUARD={idFromName:n=>n,get:n=>({
  async fetch(url,options){
   const u=new URL(url);
   const job=u.searchParams.get('job');
   assert.equal(n,'erp:maintenance:v1:'+job);
   assert.equal(options.method,'GET');
   assert.equal(u.pathname,'/maintenance/audit');
   reads.push(job);
   return Response.json(await receive(store,u,env,epoch+55*60000));
  }
 })};
 const request=(suffix='',method='GET')=>notificationSummary(new Request('https://erp.private/maintenance'+suffix,{method}),env);
 for(const args of [['?job=video'],['/start'],['','POST']])assert.equal((await request(...args)).status,404);
 assert.equal(reads.length,0);
 const out=await (await request()).json();
 assert.deepEqual(reads.sort(),['mirror','video']);
 assert.deepEqual(writes,[]);
 assert.deepEqual(Object.keys(out).sort(),['checkedAt','incidents']);
 assert.deepEqual(out.incidents,['mirror-'+(epoch+17*60000)+'-missing','video-'+(epoch+12*60000)+'-missing']);
 env.PRODUCTION_SCHEDULE_GUARD.get=()=>({fetch:async()=>new Response('',{status:500})});
 assert.equal((await request()).status,503);
});
test('hourly check persists a stable first-success fingerprint and detects a changed completion',async()=>{
 const env={ERP_CRON_START:new Date(epoch).toISOString()};
 const t=epoch+12*60000;
 const entry={job:'video',slot:t,started:t+4000,ended:t+4400,state:'success',counts:{videos:1,verified:1,tabs:[1,0,0]}};
 const s=new Map([['receipt:'+t,entry]]);
 const storage={get:k=>s.get(k),put:(k,v)=>s.set(k,v),list:()=>s};
 const run=(path,ts)=>receive(storage,new URL('https://internal/maintenance/'+path+'?job=video'),env,ts);
 assert.deepEqual(await run('watch',epoch+52*60000),{alerts:0});
 assert.equal(s.get('receiptAudit').checked,epoch+52*60000);
 const old=structuredClone(s.get('receiptAudit').seen);
 entry.ended++;
 assert.deepEqual((await run('audit',epoch+53*60000)).incidents,['video-'+t+'-changed']);
 assert.deepEqual(await run('watch',epoch+112*60000),{alerts:1});
 assert.deepEqual(s.get('receiptAudit').seen,old);
});
