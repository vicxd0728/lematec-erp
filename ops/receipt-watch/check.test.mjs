import test from 'node:test';
import assert from 'node:assert/strict';
import {epoch,inspect,offsets,reconcile} from './check.mjs';
const minute=60000, cycle=360*minute;
const fixture=job=>{
 const slot=epoch+offsets[job]*minute;
 const counts=job==='video'?{videos:4,verified:4,tabs:[1,2,1]}:
  {checked:19,details:1,pending:3,created:1,linked:1,already:1,review:0,overflow:false};
 return {job,start:epoch,history:[{job,slot,state:'success',counts,started:slot+38000,ended:slot+42000}],next:slot+cycle};
};
const run=(r,elapsed=36)=>inspect(r.job,r,r.next-cycle+elapsed*minute);
for(const job of Object.keys(offsets)){
 test(job+' activation and missing or late receipt',()=>{
  const r=fixture(job);
  assert.deepEqual(inspect(job,{...r,next:r.next-cycle,history:[]},epoch).rows,[]);
  r.history=[];
  assert.equal(run(r,34).rows[0].state,'waiting');
  assert.equal(run(r,35).rows[0].state,'missing');
 });
 test(job+' detects failed, uncertain, duplicate and long running',()=>{
  const r=fixture(job);
  for(const s of ['failed','review','timeout']){
   r.history[0].state=s;
   assert.equal(run(r).rows[0].state,s);
  }
  r.history[0].state='running';
  assert.equal(run(r,10).rows[0].state,'running');
  assert.equal(run(r,35).rows[0].state,'timeout');
  r.history.push({...r.history[0]});
  assert.equal(run(r).rows[0].state,'duplicate');
 });
 test(job+' same minute with seconds, stable success, unexpected changes, bad counts',()=>{
  const r=fixture(job), first=reconcile([run(r)]);
  assert.deepEqual(first.incidents,[]);
  assert.deepEqual(reconcile([run(r)],first.seen),first);
  r.history[0].ended+=1;
  assert.match(reconcile([run(r)],first.seen).incidents[0],/-changed$/);
  r.history[0].counts[job==='video'?'verified':'pending']=8;
  assert.equal(run(r).rows[0].state,'mismatch');
  r.history[0].ended+=35*minute;
  assert.equal(run(r).rows[0].state,'late');
 });
 test(job+' schedule drift and missing inspector',()=>{
  const r=fixture(job);
  assert.throws(()=>inspect(job,{...r,next:r.next+1},epoch+25*minute));
  assert.equal(run(r,92).watchStale,true);
  assert.equal(run({...r,alarmCheck:{at:epoch+52*minute}},92).watchStale,false);
 });
}
test('duplicate watchdog notices are collapsed',()=>{
 assert.deepEqual(reconcile(['video','mirror'].map(k=>run(fixture(k),100))).incidents,['watch']);
});
test('ERP read-only reporting contract with original and skipped slots',async()=>{
 const {receive}=await import('../../erp-maintenance-cron.mjs');
 for(const job of ['video','mirror']){
  const r=fixture(job),now=r.next+36*minute;
  const fake={get:async()=>({at:now-1000}),list:async()=>new Map([['receipt:'+r.history[0].slot,r.history[0]]])};
  const data=await receive(fake,new URL('https://internal/maintenance/status?job='+job),{ERP_CRON_START:new Date(epoch).toISOString()},now);
  assert.deepEqual(inspect(job,data,now).rows.map(x=>x.state),['missing','success']);
 }
});
