const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:id}=require('node:crypto');
const scenario=require('./mes_projection.cjs');
const floor='/api/workstation/events?view=floor';
test('two devices changing the same crew version and retrying one output count',async t=>{
  const f=await scenario();t.after(f.close);
  const post=cmd=>f.send(new Request('https://erp.invalid'+floor,{
    method:'POST',headers:{'X-ERP-Role':'production',Authorization:'Bearer fixture','Content-Type':'application/json'},
    body:JSON.stringify(cmd)
  }));
  const commands=[4,2].map(crewSize=>f.act('crew_change',3,{crewSize}));
  const results=await Promise.all(commands.map(post));
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  const winner=commands[results.findIndex(r=>r.ok)];
  const retry=await f.call(floor,'production',winner);
  assert.equal(retry.duplicate,true);
  assert.equal(retry.batches[0].staffing.current,winner.crewSize);
  assert.equal(retry.batches[0].events.filter(e=>e.type==='crew_change').length,1);
  const stop=f.act('end_session',4,{quantityDeferred:true});
  await f.call(floor,'production',stop);
  assert.equal((await f.call(floor,'production',stop)).duplicate,true);
  const report=f.act('report',5,{quantityDelta:7});
  const counts=await Promise.all([post(report),post(report)]);
  assert.ok(counts.every(r=>r.ok));
  const saved=await Promise.all(counts.map(r=>r.json()));
  assert.equal(saved.filter(r=>r.duplicate).length,1);
  for(const r of saved)assert.equal(r.batches[0].quantity,27);
  await f.call(floor,'production',{...report,quantityDelta:8},409);
});
test('voided session cannot receive a late count or estimate until the batch resumes',async t=>{
  const f=await scenario();t.after(f.close);
  const ended=await f.call(floor,'production',f.act('end_session',3,{quantityDeferred:true}));
  const startId=ended.batches[0].events[1].eventId;
  await f.call(floor,'manager',f.act('void_session',4,{startId,reason:'QA',removedQuantity:20}));
  await f.call(floor,'production',f.act('report',5,{quantityDelta:1}),409);
  await f.call(floor,'production',f.act('estimate',5,{estimatePct:50}),409);
  await f.call(floor,'production',f.act('resume',5,{crewSize:2,productionLine:'line2'}));
  const saved=await f.call(floor,'production',f.act('report',6,{quantityDelta:1}));
  assert.equal(saved.batches[0].quantity,1);
});
test('floor correction of yesterday’s 20 to 12 is not negative output today',async t=>{
  const f=await scenario();t.after(f.close);
  const day=(await f.call('/api/manager/today','manager')).day;
  await f.call('/api/workstation/events?planning=1','manager',f.act('daily-plan',0,{target:55,day,planVersion:0}));
  const midnight=Date.parse(day+'T00:00:00+08:00');
  const rows=f.db.prepare('SELECT * FROM floor_events ORDER BY sequence').all();
  for(const [index,row] of rows.entries()){
    const e=JSON.parse(row.body);
    e.occurredAt=e.receivedAt=new Date(midnight-(4-index)*60000).toISOString();
    f.db.prepare('UPDATE floor_events SET body=? WHERE batch_id=? AND sequence=?').run(JSON.stringify(e),row.batch_id,row.sequence);
  }
  const now=midnight+900000;t.mock.method(Date,'now',()=>now);
  const occurredAt=new Date(now).toISOString();
  await f.call(floor,'production',f.act('end_session',3,{occurredAt,quantityDeferred:true}));
  const correctsEventId=JSON.parse(rows[2].body).eventId;
  const fix=f.act('correct',4,{occurredAt,correctsEventId,correctedQuantity:12,reason:'QA'});
  await f.call(floor,'manager',fix);
  assert.ok((await f.call(floor,'manager',fix)).duplicate);
  const read=async()=>{
    const s=await f.call('/api/workstation/order-summary?id='+f.source.id,'manager');
    const live=await f.call('/api/workstation/live?overview=1','manager');
    return {total:s.total.quantity,today:s.daily.quantity,trend:live.trend.days[0]?.quantity,hour:live.trend.hours[0]};
  };
  assert.deepEqual(await read(),{total:12,today:0,trend:0,hour:0});
  await f.call(floor,'manager',f.act('correct',5,{occurredAt,correctsEventId,correctedQuantity:14,reason:'QA'}));
  await f.call(floor,'production',f.act('report',6,{occurredAt,quantityDelta:5}));
  assert.deepEqual(await read(),{total:19,today:5,trend:5,hour:5});
  await f.call(floor,'manager',f.act('void_session',7,{occurredAt,startId:JSON.parse(rows[1].body).eventId,removedQuantity:19,reason:'QA'}));
  assert.deepEqual(await read(),{total:0,today:0,trend:0,hour:0});
});
test('checkpoint after full reversal keeps only the replacement line, notes and report IDs',async t=>{
  const f=await scenario();t.after(f.close);
  const send=(type,v,fields={},role='production')=>f.call(floor,role,f.act(type,v,fields));
  const first=(await send('end_session',3,{quantityDeferred:true})).batches[0];
  await send('void_session',4,{startId:first.events[1].eventId,removedQuantity:20,reason:'QA'},'manager');
  await send('resume',5,{productionLine:'line2',crewSize:2});
  const report=await send('report',6,{quantityDelta:6,workNote:'QA-VALID'});
  const {day,slot}=report.reportPeriod;
  const result=await send('checkpoint',7,{day,slot,reportStatus:'working'});
  const c=result.batches[0].checkpoints[0];
  assert.deepEqual([c.quantity,c.productionLines,c.workNotes,c.reportIds],[6,['line2'],['QA-VALID'],[report.event.eventId]]);
  assert.equal(result.batches[0].events[1].workNote,'PRIVATE-NOTE');
  await f.call('/api/workstation/events?planning=1','manager',f.act('correct',7,{
    correctsEventId:report.event.eventId,correctedQuantity:2,reason:'QA'}),409);
  const later=c.cutoff+1000;t.mock.method(Date,'now',()=>later);
  const occurredAt=new Date(later).toISOString();
  const fresh=await send('report',7,{quantityDelta:3,occurredAt});
  const fix=f.act('correct',8,{correctsEventId:fresh.event.eventId,correctedQuantity:2,reason:'QA',occurredAt});
  const edit=()=>f.call('/api/workstation/events?planning=1','manager',fix);
  const updated=(await edit()).batches[0];
  assert.equal(updated.quantity,8);
  assert.equal(updated.checkpoints[0].quantity,6);
  assert.equal((await edit()).duplicate,true);
});
test('overnight full reversal removes output in original hours without a negative today',async t=>{
  const f=await scenario();t.after(f.close);
  const day=(await f.call('/api/manager/today','manager')).day;
  await f.call('/api/workstation/events?planning=1','manager',f.act('daily-plan',0,{target:55,day,planVersion:0}));
  const start=Date.parse(day+'T00:00:00+08:00');
  const rows=f.db.prepare('SELECT * FROM floor_events ORDER BY sequence').all();
  for(const [index,row] of rows.entries()){
    const event=JSON.parse(row.body);
    event.occurredAt=event.receivedAt=new Date(start-(3-index)*60000).toISOString();
    f.db.prepare('UPDATE floor_events SET body=? WHERE batch_id=? AND sequence=?').run(JSON.stringify(event),row.batch_id,row.sequence);
  }
  const now=start+1200000;t.mock.method(Date,'now',()=>now);
  const occurredAt=new Date(now).toISOString();
  await f.call(floor,'production',f.act('end_session',3,{quantityDelta:7,occurredAt}));
  await f.call(floor,'manager',f.act('void_session',4,{startId:JSON.parse(rows[1].body).eventId,removedQuantity:27,reason:'QA',occurredAt}));
  const snapshot=await f.call('/api/workstation/live?overview=1','vic');
  const active=snapshot.orders.find(o=>o.today);
  assert.equal(active.quantity,0);assert.equal(active.today.quantity,0);
  assert.equal(snapshot.trend.days[0].quantity,0);assert.ok(snapshot.trend.hours.every(n=>n===0));
});
test('floor supervisor edits and latest run reversal are atomic, replay safe and visible across views',async t=>{
  const f=await scenario();t.after(f.close);
  const send=(cmd,role='manager',status=200)=>f.call(floor,role,cmd,status);
  const first=await send(f.act('end_session',3,{quantityDeferred:true}));
  const old=first.batches[0].events[1];
  const started=await send(f.act('resume',4,{crewSize:5,productionLine:'line1'}),'production');
  const start=started.event;
  await send(f.act('crew_change',5,{crewSize:4}),'production');
  await send(f.act('end_session',6,{quantityDeferred:true}),'production');
  const report=await send(f.act('report',7,{quantityDelta:9,estimatePct:70}),'production');
  const fix=f.act('correct_crew',8,{crewEventId:start.eventId,correctedCrew:2,reason:'QA'});
  await send(fix,'production',403);
  await send({...fix,crewEventId:old.eventId},'vic',409);
  await send(fix);assert.equal((await send(fix)).duplicate,true);
  await send({...fix,correctedCrew:4},'manager',409);
  const qty=f.act('correct',9,{correctsEventId:report.event.eventId,correctedQuantity:7,reason:'QA'});
  await send(qty,'production',403);
  assert.equal((await send(qty)).batches[0].quantity,27);
  const undo=f.act('void_session',10,{startId:start.eventId,reason:'QA',removedQuantity:7});
  for(const role of ['production','warehouse','purchase'])await send(undo,role,403);
  await send({...undo,removedQuantity:20},'manager',409);
  await send({...undo,startId:old.eventId},'manager',409);
  await send({...undo,expectedVersion:9},'manager',409);
  const checkpoint=JSON.stringify({cutoff:Date.now()+60000,confirmedAt:new Date().toISOString()});
  f.db.prepare('INSERT INTO floor_checkpoints (batch_id,day,slot,request_id,body) VALUES (?,?,?,?,?)').run(undo.workUnitId,'2026-12-20','am',id(),checkpoint);
  await send(undo,'manager',409);
  f.db.prepare('DELETE FROM floor_checkpoints WHERE batch_id=?').run(undo.workUnitId);
  const result=await send(undo);
  const b=result.batches[0];assert.equal(b.quantity,20);assert.equal(b.estimatePct,null);
  assert.equal(b.activeMs,first.batches[0].activeMs);
  assert.equal(b.staffing.personMs,first.batches[0].staffing.personMs);
  assert.equal((await send(undo)).duplicate,true);
  await send({...undo,removedQuantity:8},'manager',409);
  await send({...undo,expectedVersion:11,requestId:id()},'manager',409);
  await send({...qty,expectedVersion:11,requestId:id(),occurredAt:new Date().toISOString()},'manager',409);
  const summary=await f.call('/api/workstation/order-summary?id='+f.source.id,'manager');
  assert.equal(summary.total.quantity,20);
  const mgr=await f.call('/api/manager/today','manager');
  assert.equal(mgr.orders.find(o=>o.id===f.source.id).batches[0].quantity,20);
});
test('variable crew 5/4/6 over 30/20/10 minutes and historical correction',async()=>{
  const {openLedger}=await import('../erp-workstation-core.mjs');
  const unit=id(),events=[],l=openLedger(events,()=>{},{workUnitId:unit,quantity:1000});
  const record=(type,m,extra={})=>{
    const now=Date.parse('2026-12-20T23:30:00+08:00')+m*60000;
    return l.accept({type,requestId:id(),workUnitId:unit,expectedVersion:events.length,occurredAt:new Date(now).toISOString(),quantityDelta:0,...extra},now,'vic').event;
  };
  const start=record('start',0,{crewSize:5});
  const change=record('crew_change',30,{crewSize:4});record('crew_change',50,{crewSize:6});
  record('end_session',60,{quantityDelta:100});
  assert.equal(l.state().staffing.personMs/60000,290);
  assert.equal(l.state().activeMs/60000,60);
  record('correct_crew',70,{crewEventId:change.eventId,correctedCrew:3,reason:'QA'});
  assert.equal(l.state().staffing.personMs/60000,270);
  record('void_session',71,{startId:start.eventId,removedQuantity:100,reason:'QA'});
  assert.equal(l.state().quantity,0);assert.equal(l.state().staffing.personMs,0);
});
test('LIVE overview: authenticated read only, shared execution counted once, Taipei split, no notes',async t=>{
  const f=await scenario();t.after(f.close);
  const url='/api/workstation/live?overview=1',read=role=>f.call(url,role);
  const day=(await f.call('/api/manager/today','manager')).day;
  await f.call('/api/workstation/events?planning=1','manager',f.act('daily-plan',0,{target:55,day,planVersion:0}));
  await f.call(url,'qc',null,403);
  await f.call(url,'vic',{},405);
  const count=()=>f.db.prepare('SELECT total_changes() n').get().n,at=count();
  for(const role of ['manager','vic','production','purchase','warehouse','sales','viewer','ai']){
    const data=await read(role);
    assert.deepEqual(data.trend.days,[{day,count:1,target:55,quantity:20}]);
    assert.equal(data.trend.hours.reduce((a,b)=>a+b),20);
    assert.equal(data.orders.filter(r=>r.today).length,1);
    assert.equal(data.orders.filter(r=>r.shared).length,1);
    assert.equal(data.orders.filter(r=>r.batches[0]).length,1);
    assert.ok(!JSON.stringify(data).includes(f.source.id));
    assert.doesNotMatch(JSON.stringify(data),/PRIVATE|token|requestId|workNote|actorRole|customer|cost|price/i);
  }
  assert.equal(count(),at);
  const start=Date.parse(day+'T00:00:00+08:00');
  const events=f.db.prepare('SELECT * FROM floor_events ORDER BY sequence').all();
  for(const [index,row] of events.entries()){
    const e=JSON.parse(row.body);
    e.occurredAt=e.receivedAt=new Date(start-(3-index)*60000).toISOString();
    f.db.prepare('UPDATE floor_events SET body=? WHERE batch_id=? AND sequence=?').run(JSON.stringify(e),row.batch_id,row.sequence);
  }
  const now=start+20*60000;t.mock.method(Date,'now',()=>now);
  await f.call(floor,'production',f.act('end_session',3,{occurredAt:new Date(now).toISOString(),quantityDelta:7,estimatePct:60}));
  const cross=await read('vic'),order=cross.orders.find(o=>o.today);
  assert.equal(order.today.quantity,7);assert.equal(order.quantity,27);assert.equal(cross.trend.hours[0],7);
  assert.equal(order.batches[0].estimatePct,60);assert.equal(order.batches[0].activeMs,22*60000);
  assert.equal(order.batches[0].state,'paused');
  const batch=f.db.prepare('SELECT * FROM floor_batches').get(),unit=id();
  const job={...JSON.parse(batch.job),workUnitId:unit,batch:2,quantity:10};
  f.db.prepare('INSERT INTO floor_batches VALUES (?,?,?,?)').run(unit,batch.order_id,JSON.stringify(job),now);
  for(const row of events){
    const e={...JSON.parse(row.body),eventId:id(),workUnitId:unit,quantityDelta:JSON.parse(row.body).type==='report'?4:0};
    e.occurredAt=e.receivedAt=new Date(now).toISOString();
    f.db.prepare('INSERT INTO floor_events VALUES (?,?,?)').run(unit,row.sequence,JSON.stringify(e));
  }
  const overflow=await read('manager');
  assert.equal(overflow.trend.missing,1);
  assert.deepEqual(overflow.trend.days,[]);
  f.db.prepare('UPDATE floor_batches SET job=? WHERE id=?').run(JSON.stringify({...JSON.parse(batch.job),quantity:90,window:{from:now-3600000,to:now-600000}}),batch.id);
  const two=await read('manager');
  assert.equal(two.orders.find(o=>o.today).batches.length,2);
  assert.deepEqual(two.trend.days,[{day,count:1,target:55,quantity:11}]);
  assert.equal(two.trend.hours[0],11);
  const split=two.orders.find(o=>o.today).batches;
  assert.equal(split.find(b=>b.batch===1).gapMs,600000);
  assert.equal(split.find(b=>b.batch===2).gapMs,null);
  const old=await f.call('/api/workstation/live','manager');
  assert.equal(old.trend,undefined);assert.equal(old.orders.find(o=>o.today).batches[0].gapMs,undefined);
});
test('one order and linked assembly have the same effective time, crew, estimate and output',async t=>{
  const f=await scenario();t.after(f.close);
  const read=async path=>f.call(path,'manager');
  const id=f.source.id;
  const start=(await read('/api/workstation/order?view=floor&id='+id)).batches[0].runningSince;
  const now=start+15*60000;
  t.mock.method(Date,'now',()=>now);
  const summary=()=>read('/api/workstation/order-summary?id='+id);
  const running=(await summary()).batches[0];
  assert.equal(running.crew,3);assert.equal(running.activeMs,900000);
  const end=f.act('end_session',3,{occurredAt:new Date(now).toISOString(),quantityDelta:7,estimatePct:60});
  const closed=(await f.call(floor,'production',end)).batches[0];
  assert.equal((await f.call(floor,'production',end)).duplicate,true);
  assert.equal(closed.activeMs,900000);assert.equal(closed.quantity,27);
  const mes=(await read('/api/workstation/mes')).orders;
  const today=(await read('/api/manager/today')).orders;
  for(const row of [mes.find(r=>r.id===id),mes.find(r=>r.id===f.customer),
    today.find(r=>r.id===id),await read('/api/manager/order?id='+id),await summary()]){
    const b=row.batches[0];
    assert.deepEqual([b.crew,b.lastCrew,b.activeMs,b.estimatePct,b.quantity??b.done],[null,3,900000,60,27]);
  }
  assert.equal((await f.call('/api/workstation/order-summary?id='+id,'sales')).batches,undefined);
});
test('estimates are cumulative, do not complete a batch and keep original time evidence',async t=>{
  const f=await scenario();t.after(f.close);
  const send=(c,role='production',status=200)=>f.call(floor,role,c,status);
  const pct=f.act('estimate',3,{estimatePct:60});
  await send({...pct,estimatePct:101},'production',400);
  await send(pct);assert.equal((await send(pct)).duplicate,true);
  await send({...pct,estimatePct:45},'production',409);
  const end=f.act('end_session',4,{estimatePct:100,quantityDeferred:true});
  const b=(await send(end)).batches[0];
  assert.equal(b.estimatePct,100);assert.equal(b.quantity,20);assert.equal(b.status,'paused');
  const view=await f.call('/api/manager/today','manager');
  assert.equal(view.orders.find(o=>o.id===f.source.id).batches[0].estimatePct,100);
  const c=f.act('void_time',5,{startId:b.events[1].eventId,reason:'QA'});
  for(const role of ['production','warehouse','purchase'])await send(c,role,403);
  await send({...c,reason:''},'manager',400);
  await send({...c,startId:'missing'},'manager',409);
  const result=await send(c,'manager');
  const fixed=result.batches[0];
  assert.equal(fixed.quantity,20);assert.equal(fixed.activeMs,0);assert.equal(fixed.staffing.personMs,0);
  assert.equal(fixed.events.length,6);assert.equal(fixed.estimatePct,null);
  assert.equal(fixed.timing.segments[0].voided,true);
  assert.equal((await send(c,'manager')).duplicate,true);
  await send({...c,expectedVersion:6,requestId:id()},'manager',409);
  await send({...c,reason:'changed'},'manager',409);
  assert.equal(f.source.erpStatus,'生產中');
});
test('void a running clock, preserve prior hours, exclude overnight voids, resume once',async()=>{
  const {openLedger}=await import('../erp-workstation-core.mjs');
  const unit=id(),job={workUnitId:unit,quantity:100},events=[];
  const l=openLedger(events,()=>{},job);
  const log=(type,minute,more={})=>{
    const now=Date.parse('2026-12-14T23:00:00+08:00')+minute*60000;
    return l.accept({type,requestId:id(),workUnitId:unit,expectedVersion:events.length,occurredAt:new Date(now).toISOString(),quantityDelta:0,...more},now,'vic').event;
  };
  log('start',0,{crewSize:3});log('end_session',10,{estimatePct:25,quantityDelta:2});
  const open=log('resume',20,{crewSize:4});log('crew_change',45,{crewSize:5});
  log('void_time',90,{startId:open.eventId,reason:'QA'});
  assert.equal(l.state().staffing.last,3);
  assert.equal(l.state().status,'paused');assert.equal(l.state().estimatePct,25);
  assert.equal(l.state().activeMs,600000);assert.equal(l.state().staffing.personMs,1800000);
  log('resume',100,{crewSize:2});log('end_session',120,{quantityDelta:98});
  assert.equal(l.state().timing.state,'complete');assert.equal(l.state().quantity,100);
  assert.equal(l.state().staffing.personMs,4200000);
  assert.throws(()=>log('void_time',121,{startId:open.eventId,reason:'QA'}));
});
test('shared priority follows only execution order, closing verifies chosen shift and receipt',async t=>{
  const f=await scenario();t.after(f.close);
  const read=()=>f.call('/api/manager/today','manager'),day=(await read()).day;
  const next=new Date(Date.parse(day+'T00:00:00Z')+86400000).toISOString().slice(0,10);
  const assignment={rank:1,crew:5,lead:'QA',line:'line2'};
  const plan=f.act('daily-plan',0,{target:55,day,planVersion:0,assignment});
  const send=(p,role='manager',code=200)=>f.call('/api/workstation/events?planning=1',role,p,code);
  await send(plan,'warehouse',403);
  await send(plan);await send(plan);await send({...plan,assignment:null},'manager',409);
  await send({...plan,requestId:id(),planVersion:1,assignment:undefined,target:60});
  const o=(await read()).orders.find(r=>r.id===f.source.id);
  assert.deepEqual(o.assignment,assignment);assert.equal(o.daily,60);
  assert.equal((await read()).orders.find(r=>r.id===f.customer).workId,f.source.id);
  const rows=await f.call('/api/workstation/orders?view=floor','production');
  assert.deepEqual(rows.orders.find(r=>r.id===f.source.id).assignment,assignment);
  await f.call(floor,'manager',f.act('plan-order',0,{startAt:next+'T09:00:00+08:00',issueBy:next+'T08:00:00+08:00'}));
  const v=await read();assert.equal(v.tomorrowChoices.length,1);
  const review={inspection:'A',inbound:'B',carry:'C',receiver:'QA',prep:'OK'};
  const c={action:'handover-save',requestId:id(),day,expectedVersion:0,note:'QA',nextOrder:v.nextOrder,openCases:[],review};
  const save=(p,status=200)=>f.call('/api/manager/record','manager',p,status);
  await save({...c,nextOrder:null},409);
  await save({...c,review:{...review,receiver:''}},422);
  await save(c);await save(c);
  const result=(await read()).handover;
  assert.equal(result.version,1);assert.deepEqual(result.review,review);assert.equal(result.nextOrderId,f.source.id);
  await save({...c,requestId:id(),expectedVersion:1,review:undefined},409);
});
