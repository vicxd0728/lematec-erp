import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {jobs,openLedger,stationJobs} from './core.mjs';
import {orders,orderProgress,demoSamples,calculateEstimate,completedSamples,demoShiftWindows,projectFinish} from './orders.mjs';

const since=Date.parse('2026-11-30T01:00:00Z');
const command=(type,version,offset,quantityDelta=0,more={})=>({
  workUnitId:'QA-WU-001', requestId:randomUUID(), type, expectedVersion:version,
  occurredAt:new Date(since+1000*offset).toISOString(),quantityDelta,...more,
});

test('board keeps ERP source status and physical work stage separate',()=>{
  assert.equal(orders.first.erpStatus,'生產中');
  const waiting=[{planned:100,quantity:0,status:'unassigned'},{planned:60,quantity:0,status:'unassigned'}];
  assert.deepEqual(orderProgress(waiting),{planned:160,quantity:0,remaining:160,stage:'waiting'});
  assert.deepEqual(orderProgress([{...waiting[0],quantity:40,status:'running'},waiting[1]]),
    {planned:160,quantity:40,remaining:120,stage:'active'});
  assert.equal(orderProgress([{planned:100,quantity:100,status:'done'}]).stage,'active');
  assert.equal(orderProgress([{planned:100,quantity:100,status:'handedOff'}]).stage,'handedOff');
});

test('forecast uses eligible samples, skips lunch, and withholds dates while paused or without a calendar',()=>{
  const job=stationJobs.a;
  const now=Date.parse('2026-12-07T11:45:00+08:00');
  const windows=demoShiftWindows(now);
  const active={status:'running',quantity:40,events:[]};
  assert.deepEqual(calculateEstimate(job,active,demoSamples,now,windows),{
    remaining:60,sampleCount:5,workMs:3600000,finishAt:'2026-12-07T05:45:00.000Z',blocked:null,
  });
  const paused=calculateEstimate(job,{...active,status:'paused'},demoSamples,now,windows);
  assert.equal(paused.workMs,3600000);
  assert.equal(paused.finishAt,null);
  assert.equal(paused.blocked,'paused');
  assert.equal(calculateEstimate(job,active,demoSamples,now).blocked,'schedule');
  assert.equal(calculateEstimate(job,active,demoSamples.slice(0,4),now,windows).blocked,'history');
  assert.equal(calculateEstimate(orders.third.jobs.a,active,demoSamples,now,windows).sampleCount,0);
  const friday=Date.parse('2026-12-11T16:50:00+08:00');
  assert.equal(projectFinish(20*60000,friday,demoShiftWindows(friday)),'2026-12-14T00:10:00.000Z');
});

test('sample history includes audited net assembly time, excluding rework and partial closures',()=>{
  const base={job:stationJobs.a,handoff:{},quantity:100,timing:{state:'complete',activeMs:1500000,pausedMs:900000},
    events:[],reworkReport:{registered:0}};
  const samples=completedSamples([base,{...base,handoff:null},{...base,reworkReport:{registered:5}},
    {...base,timing:{...base.timing,state:'review'}},{...base,events:[{type:'short_close'}]}]);
  assert.deepEqual(samples,[{sampleId:'QA-WU-001',sku:'QA-FLT',stationId:'QA-ASSEMBLY',quantity:100,activeMs:1500000}]);
});

test('station dispatch requires the exact issued picking record and supervisor permission',()=>{
  const a=openLedger([],()=>{},stationJobs.a);
  const b=openLedger([],()=>{},stationJobs.b);
  const dispatch=command('dispatch',0,0);
  assert.equal(a.state().status,'unassigned');
  assert.throws(()=>a.accept(command('start',0,0),since),{status:409});
  assert.throws(()=>a.accept(dispatch,since),{status:403});
  assert.throws(()=>b.accept({...dispatch,workUnitId:stationJobs.b.workUnitId},since,'supervisor'),{status:409});
  const receipt=a.accept(dispatch,since,'supervisor').event;
  assert.equal(receipt.pickingId,'QA-PICK-001');
  assert.deepEqual(a.accept(dispatch,since,'supervisor'),{event:receipt,duplicate:true});
  assert.equal(a.state().status,'ready');
  assert.equal(b.state().version,0);
  a.accept(command('start',1,10),since+10000);
  assert.equal(a.state().status,'running');
});

test('station handoff requires the original finish receipt and preserves reported quantity',()=>{
  const stored=[];
  const fromStorage=()=>openLedger(stored.slice(),event=>stored.push(event),stationJobs.a);
  function accept(cmd,role='operator') {
    return fromStorage().accept(cmd,since+300000,role);
  }
  accept(command('dispatch',0,0),'supervisor');
  accept(command('start',1,20));
  accept(command('report',2,40,100));
  assert.throws(()=>accept(command('handoff',3,50),'supervisor'),{status:409});
  const finish=accept(command('finish',3,60)).event;
  const handoff=command('handoff',4,120,0,{finishEventId:finish.eventId,reason:'點收 100 件'});
  assert.throws(()=>accept(handoff),{status:403});
  assert.throws(()=>accept({...handoff,finishEventId:'QA-B-EVT-4'},'supervisor'),{status:409});
  const receipt=accept(handoff,'supervisor').event;
  assert.equal(receipt.handoffQuantity,100);
  assert.equal(receipt.quantityDelta,0);
  assert.equal(receipt.destination,'quality');
  assert.deepEqual(accept(handoff,'supervisor'),{event:receipt,duplicate:true});
  assert.throws(()=>accept({...handoff,reason:'不同備註'},'supervisor'),{status:409});
  assert.throws(()=>accept({...handoff,requestId:randomUUID(),expectedVersion:5},'supervisor'),{status:409});
  const state=fromStorage().state();
  assert.equal(state.status,'handedOff');
  assert.equal(state.quantity,100);
  assert.equal(state.version,5);
  assert.equal(state.timing.activeMs,40000);
  assert.equal(state.handoff.finishEventId,finish.eventId);
});

test('station handoff records a supervisor review when work timing was delayed',()=>{
  const ledger=openLedger([],()=>{},stationJobs.a);
  const now=since+800000;
  ledger.accept(command('dispatch',0,0),now,'supervisor');
  ledger.accept(command('start',1,10),now);
  ledger.accept(command('report',2,20,100),now);
  const finish=ledger.accept(command('finish',3,30),now).event;
  assert.equal(ledger.state().timing.state,'review');
  const handoff=command('handoff',4,40,0,{finishEventId:finish.eventId});
  assert.throws(()=>ledger.accept(handoff,now,'supervisor'),{status:400});
  const {event}=ledger.accept({...handoff,reason:'以現場工時紀錄核對'},now,'supervisor');
  assert.equal(event.reason,'以現場工時紀錄核對');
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

test('supervisor can close a partially reported batch without increasing its quantity',()=>{
  const ledger=openLedger([],()=>{},jobs.a);
  const other=openLedger([],()=>{},jobs.b);
  const accept=(c,r='operator')=>ledger.accept(c,since+180000,r);
  accept(command('start',0,0));
  assert.throws(()=>accept(command('short_close',1,15,0,{reason:'未完成'}),'supervisor'),{status:400});
  accept(command('report',1,20,30));
  accept(command('pause',2,60,0,{pauseReason:'materials'}));
  const close=command('short_close',3,150,0,{reason:'停止後續組立'});
  assert.throws(()=>accept(close),{status:403});
  assert.throws(()=>accept({...close,reason:''},'supervisor'),{status:400});
  const event=accept(close,'supervisor').event;
  assert.equal(event.remainingQuantity,70);
  assert.deepEqual(accept(close,'supervisor'),{event,duplicate:true});
  assert.throws(()=>accept({...close,reason:'不同原因'},'supervisor'),{status:409});
  assert.throws(()=>accept(command('resume',4,155)),{status:409});
  assert.throws(()=>accept(command('report',4,155,1)),{status:409});
  assert.equal(other.state().status,'ready');
  assert.equal(other.state().quantity,0);
  const state=ledger.state();
  assert.equal(state.quantity,30);
  assert.equal(state.status,'shortClosed');
  assert.deepEqual([state.timing.activeMs,state.timing.pausedMs,state.timing.elapsedMs],[60000,90000,150000]);
});

test('reopening links to the latest partial close and isolates its elapsed time',()=>{
  const ledger=openLedger([],()=>{});
  const accept=(c,role='operator')=>ledger.accept(c,since+240000,role);
  accept(command('start',0,0));
  accept(command('report',1,20,30));
  const close=accept(command('short_close',2,60,0,{reason:'待確認'}),'supervisor').event;
  const reopened=command('reopen',3,120,0,{reopensEventId:close.eventId,reason:'主管核准接續'});
  assert.throws(()=>accept(reopened),{status:403});
  assert.throws(()=>accept({...reopened,reopensEventId:'QA-EVT-1'},'supervisor'),{status:400});
  const receipt=accept(reopened,'supervisor').event;
  assert.deepEqual(accept(reopened,'supervisor'),{event:receipt,duplicate:true});
  assert.throws(()=>accept({...reopened,reason:'新原因'},'supervisor'),{status:409});
  assert.equal(ledger.state().status,'paused');
  assert.equal(ledger.state().quantity,30);
  assert.equal(ledger.state().shortClose,null);
  assert.equal(ledger.state().pause.reason,'reopen');
  assert.equal(ledger.state().timing.finishedAt,null);
  assert.throws(()=>accept(command('report',4,130,70)),{status:409});
  accept(command('resume',4,150));
  accept(command('report',5,180,70));
  accept(command('finish',6,210));
  assert.throws(()=>accept(command('reopen',7,220,0,{reopensEventId:close.eventId,reason:'測試'}),'supervisor'),{status:409});
  const {timing}=ledger.state();
  assert.deepEqual([timing.activeMs,timing.pausedMs,timing.closedMs,timing.elapsedMs],[120000,30000,60000,210000]);
  assert.deepEqual(timing.segments.map(s=>[s.kind,s.startEventId,s.endEventId]),[
    ['work','QA-EVT-1','QA-EVT-3'],['closed','QA-EVT-3','QA-EVT-4'],
    ['pause','QA-EVT-4','QA-EVT-5'],['work','QA-EVT-5','QA-EVT-7'],
  ]);
});

test('rework retains the original output, with quantity and closure checks',()=>{
  const ledger=openLedger([],()=>{});
  const accept=(c,role='operator')=>ledger.accept(c,since+200000,role);
  accept(command('start',0,0));
  const early=accept(command('report',1,10,100)).event;
  const rework=command('rework_open',2,20,0,{reworkQuantity:8,reason:'檢查試點接合處'});
  assert.throws(()=>accept(rework),{status:403});
  assert.throws(()=>accept({...rework,reworkQuantity:101},'supervisor'),{status:400});
  const original=accept(rework,'supervisor').event;
  assert.throws(()=>accept(command('finish',3,30)),{status:409});
  assert.throws(()=>accept(command('short_close',3,30,0,{reason:'試點'}),'supervisor'),{status:409});
  assert.throws(()=>accept(command('report',3,30,1)),{status:409});
  const part=command('rework_done',3,40,0,{reworkQuantity:3,reworkEventId:original.eventId});
  assert.throws(()=>accept({...part,reworkEventId:early.eventId}),{status:409});
  assert.throws(()=>accept({...part,reworkQuantity:9}),{status:400});
  const receipt=accept(part).event;
  assert.deepEqual(accept(part),{event:receipt,duplicate:true});
  assert.equal(ledger.state().rework.remaining,5);
  let report=ledger.state().reworkReport;
  assert.deepEqual([report.registered,report.completed,report.remaining],[8,3,5]);
  assert.deepEqual(report.cases[0].completionEvents,[{eventId:receipt.eventId,quantity:3}]);
  assert.throws(()=>accept(command('correct',4,50,0,{correctsEventId:early.eventId,correctedQuantity:4,reason:'試點'}),'supervisor'),{status:409});
  accept(command('rework_done',4,60,0,{reworkQuantity:5,reworkEventId:original.eventId}));
  assert.equal(ledger.state().rework,null);
  assert.equal(ledger.state().quantity,100);
  const second=accept(command('rework_open',5,70,0,{reworkQuantity:2,reason:'複驗待返工'}),'supervisor').event;
  report=ledger.state().reworkReport;
  assert.deepEqual([report.registered,report.completed,report.remaining],[10,8,2]);
  assert.deepEqual(report.cases.map(item=>item.eventId),[original.eventId,second.eventId]);
  assert.equal(report.cases[0].completedAt,command('finish',0,60).occurredAt);
  assert.equal(report.cases[1].completedAt,null);
  accept(command('rework_done',6,80,0,{reworkQuantity:2,reworkEventId:second.eventId}));
  accept(command('finish',7,90));
  assert.equal(ledger.state().status,'done');
});
