import {test} from 'node:test';
import assert from 'node:assert/strict';
import worker,{pulse} from './pulse.mjs';
const now=Date.now(), checkedAt=new Date(now).toISOString();
const fake=(incidents,extra={})=>({fetch:async()=>Response.json({checkedAt,incidents,private:'PRIVATE',...extra})});
const check=async(service)=> (await (await pulse(service,now)).text()).trim();
test('exact health only, no request forwarded',async()=>{
 let called=0;
 const res=await worker.fetch(new Request('https://qa.invalid/v1/health',{headers:{authorization:'not-forwarded'}}),
 {CHECK:{async fetch(u,o){called++;assert.equal(u,'https://erp.private/maintenance');assert.equal(o.method,'GET');assert.equal(o.headers,undefined);return fake([]).fetch()}}},{});
 assert.equal(called,1);assert.equal(await res.text(),'ERP_SIGNAL_V1 OK '+checkedAt+'\n');
 assert.match(res.headers.get('X-Robots-Tag'),/noindex/);
});
test('reject other paths, writes and query strings', async()=>{
 for(const [p,method] of [['/','GET'],['/v1/health?test=1','GET'],['/v1/health','POST'],['/v1/health','PUT'],['/v1/health','HEAD'],['/notes','GET']])
  assert.equal((await worker.fetch(new Request('https://qa.invalid'+p,{method}),{},{})).status,404);
});
test('opaque stable alert, insensitive to ordering and duplicates',async()=>{
 const x='mirror-1798438620000-failed',y='video-1798438320000-missing';
 const val=await check(fake([x,y]));assert.match(val,/^ERP_SIGNAL_V1 ALERT-[0-9a-f]{16} \S+$/);
 assert.equal(val,await check(fake([y,x,y])));assert.notEqual(val,await check(fake([x])));
 assert.doesNotMatch(val,/PRIVATE|video|mirror|failed|missing|179843862/);
});
test('offline, stale, unknown or injected data never become green',async()=>{
 for(const s of [fake(['PRIVATE']),fake(null),fake([],{checkedAt:0}),fake([],{checkedAt:'invalid'}),fake([],{checkedAt:new Date(now-61000).toISOString()}),{fetch:async()=>new Response(null,{status:503})},{}])
  assert.equal(await check(s),'ERP_SIGNAL_V1 UNKNOWN '+checkedAt);
});
