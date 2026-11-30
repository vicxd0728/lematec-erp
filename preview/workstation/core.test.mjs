import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {jobs,openLedger} from './core.mjs';

const since=Date.parse('2026-11-30T01:00:00Z');
const command=(type,version,offset,quantityDelta=0,more={})=>({
  workUnitId:'QA-WU-001', requestId:randomUUID(), type, expectedVersion:version,
  occurredAt:new Date(since+1000*offset).toISOString(),quantityDelta,...more,
});

test('durable adapter stores one audited correction and preserves stage time',()=>{
  const stored=[];
  function accept(cmd,role='operator') {
    return openLedger(stored.slice(),event=>stored.push(event)).accept(cmd,since+250000,role);
  }
  accept(command('start',0,0));
  const report=accept(command('report',1,30,30)).event;
  accept(command('pause',2,60));
  const correction=command('correct',3,70,0,{correctsEventId:report.eventId,correctedQuantity:24,reason:'數量複盤'});
  assert.throws(()=>accept(correction),{status:403});
  const first=accept(correction,'supervisor').event;
  assert.deepEqual(accept(correction,'supervisor'),{event:first,duplicate:true});
  assert.equal(stored.length,4);
  assert.throws(()=>accept(command('resume',3,150)),{status:409});
  accept(command('resume',4,150));
  accept(command('report',5,180,76));
  accept(command('finish',6,240));
  const {status,quantity,timing}=openLedger(stored.slice()).state();
  assert.equal(status,'done');
  assert.equal(quantity,100);
  assert.deepEqual([timing.elapsedMs,timing.activeMs,timing.pausedMs],[240000,150000,90000]);
  assert.deepEqual(timing.segments.map(row=>row.kind),['work','pause','work']);
  assert.equal(stored[1].quantityDelta,30);
});

test('batch quantities, receipts and audit targets stay with the original work unit',()=>{
  const a=openLedger([],()=>{},jobs.a);
  const b=openLedger([],()=>{},jobs.b);
  const startA=command('start',0,0);
  const startB={...startA,workUnitId:jobs.b.workUnitId};
  assert.equal(a.accept(startA,since).event.eventId,'QA-EVT-1');
  assert.throws(()=>b.accept(startA,since),{status:404});
  assert.equal(b.accept(startB,since).event.eventId,'QA-B-EVT-1');
  const reportA=a.accept(command('report',1,20,30),since+20000).event;
  assert.throws(()=>b.accept(command('report',1,20,61,{workUnitId:jobs.b.workUnitId}),since+20000),{status:400});
  b.accept(command('report',1,20,60,{workUnitId:jobs.b.workUnitId}),since+20000);
  assert.throws(()=>b.accept(command('correct',2,25,0,{workUnitId:jobs.b.workUnitId,correctsEventId:reportA.eventId,correctedQuantity:24,reason:'測試'}),since+25000,'supervisor'),{status:400});
  b.accept(command('finish',2,40,0,{workUnitId:jobs.b.workUnitId}),since+40000);
  assert.equal(b.state().status,'done');
  assert.equal(a.state().status,'running');
  assert.equal(a.state().quantity,30);
  assert.equal(b.state().quantity,60);
});

test('handoff reasons persist on receipts and ended pause intervals',()=>{
  const ledger=openLedger([],()=>{});
  const accept=x=>ledger.accept(x,since+100000);
  accept(command('start',0,0));
  const pause=command('pause',1,20,0,{pauseReason:'handoff',pauseNote:'第二班接續'});
  assert.throws(()=>accept({...pause,pauseReason:'other',pauseNote:''}),{status:400});
  assert.throws(()=>accept({...pause,pauseReason:['handoff']}),{status:400});
  const event=accept(pause).event;
  assert.equal(ledger.state().pause.reason,'handoff');
  assert.equal(ledger.state().pause.note,'第二班接續');
  assert.deepEqual(accept(pause),{event,duplicate:true});
  assert.throws(()=>accept({...pause,pauseReason:'quality'}),{status:409});
  accept(command('resume',2,40));
  const state=ledger.state();
  assert.equal(state.pause,null);
  assert.equal(state.timing.pausedMs,20000);
  assert.equal(state.timing.segments[1].pauseReason,'handoff');
  const oldLedger=openLedger([],()=>{});
  oldLedger.accept(command('start',0,0),since);
  oldLedger.accept(command('pause',1,20),since+20000);
  assert.equal(oldLedger.state().pause.reason,null);
});
