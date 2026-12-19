const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:id}=require('node:crypto');
const scenario=require('./mes_projection.cjs');
const floor='/api/workstation/events?view=floor';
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
