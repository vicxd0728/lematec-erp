const assert=require('node:assert/strict');
const {test}=require('node:test');
const {DatabaseSync}=require('node:sqlite');
const {randomUUID}=require('node:crypto');
const {readFileSync}=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
require('./shift_execution.cjs');
require('./s_sales_direct.cjs');

test('manager display resolves only unique original product links and keeps uncertain SKU blank',async()=>{
  const {fillMissingOrderSkus}=await import('../erp-order-readiness.mjs');
  const orders=[{id:'1',productId:'aa-bb',sku:''},{id:'2',productId:'cc',sku:''},
    {id:'3',productId:'dd',sku:''},{id:'4',productId:'aa-bb',sku:'EXISTING'}];
  const rows=fillMissingOrderSkus(orders,[{notion_page_id:'aabb',sku:'QA-01'},
    {notion_page_id:'cc',sku:'A'},{notion_page_id:'cc',sku:'B'}]);
  assert.deepEqual(rows.map(row=>row.sku),['QA-01','','','EXISTING']);
  assert.equal(orders[0].sku,'');
});

test('formal material readiness shares stock, exact source order and pending-issue rules',async()=>{
  const {buildOrderReadiness}=await import('../erp-order-readiness.mjs');
  const row=(id,productId,kind='domestic',erpStatus='待領料',planned=5)=>({id,productId,kind,erpStatus,planned});
  const output=buildOrderReadiness([
    row('order1','page1'),row('order2','page1','domestic','待排程'),
    row('order3','parent','assembly','待領料',100),row('order4','s-parent'),
    row('order5','page1'),row('order6','page1','domestic','待排程'),
  ],{
    materials:[{id:'m1',notion_page_id:'page1',sku:'A-1'},
      {id:'m2',notion_page_id:'parent',sku:'A-2'},{id:'m3',notion_page_id:'s-parent',sku:'S-1'}],
    balances:[{material_id:'m1',quantity:2},{material_id:'m3',quantity:4}],
    headers:[{id:'b1',parent_material_id:'m2'}],
    components:[{bom_header_id:'b1',component_material_id:'m1',quantity:0.023}],
    picks:[{id:'pick5',source_order_notion_page_id:'order5',status:'已領料',production_quantity:5},
      {id:'pick6',source_order_notion_page_id:'order6',status:'已領料',production_quantity:5}],
    pickItems:[{pick_list_id:'pick5',required_quantity:5,picked_quantity:5},
      {pick_list_id:'pick6',required_quantity:5,picked_quantity:5}],
  });
  assert.deepEqual(output.map(row=>row.state),['shortage','review','shortage','shortage','issued_pending_sync','scheduled']);
  assert.deepEqual(output[0].lines,[{code:'A-1',needed:5,stock:2,missing:3}]);
  assert.deepEqual(output[2].lines,[{code:'A-1',needed:2.3,stock:2,missing:0.3}]);
  assert.deepEqual(output[3].lines,[{code:'S-1',needed:5,stock:4,missing:1}]);
});

async function fixture(){
  const {workstationStorage}=await import('../erp-workstation-core.mjs');
  const db=new DatabaseSync(':memory:');
  const storage={sql:{exec(query,...args){
    const statement=db.prepare(query);
    return query.startsWith('SELECT')?statement.all(...args):statement.run(...args);
  }},transactionSync(fn){
    db.exec('BEGIN');
    try{const result=fn();db.exec('COMMIT');return result;}
    catch(error){db.exec('ROLLBACK');throw error;}
  }};
  const source={id:randomUUID(),organizationId:randomUUID(),sku:'ISOLATED-SKU',productId:randomUUID(),
    planned:10,pickingId:randomUUID(),writable:true};
  const now=Date.now()-100000;
  const command=(type,unit,version,seconds,quantityDelta=0,other={})=>({
    type,workUnitId:unit,requestId:randomUUID(),expectedVersion:version,quantityDelta,
    occurredAt:new Date(now+seconds*1000).toISOString(),...other,
  });
  async function run(payload){
    const req=new Request('https://internal.invalid/workstation',{method:'POST',body:JSON.stringify({
      kind:'event',actorRole:'warehouse',source,...payload,
    })});
    return workstationStorage(req,storage);
  }
  async function send(payload,expected=200){
    const response=await run(payload);
    const data=await response.json();
    assert.equal(response.status,expected,JSON.stringify(data));
    return data;
  }
  return {source,command,send,run,db,now,storage};
}

test('an accepted start with a changed original order is paused once and retains the original receipt',async t=>{
  const {source,command,send,db}=await fixture();
  t.after(()=>db.close());
  const batch=randomUUID();
  await send({command:command('dispatch',batch,0,0,0,{requestId:batch,batchQuantity:10})});
  const start=command('start',batch,1,10,0,{crewSize:2});
  const accepted=await send({command:start});
  const conflict={kind:'start-source-conflict',source:{...source,erpStatus:'取消',writable:false},command:start};
  const stop=await send(conflict);
  assert.deepEqual(stop,{receipt:accepted.event.eventId,status:'paused'});
  assert.deepEqual(await send(conflict),stop);
  assert.equal(db.prepare('SELECT count(*) n FROM floor_clock_deadlines').get().n,0);
  const events=db.prepare('SELECT body FROM floor_events ORDER BY sequence').all().map(row=>JSON.parse(row.body));
  assert.deepEqual(events.map(event=>event.type),['dispatch','start','pause']);
  assert.equal(events.at(-1).occurredAt,start.occurredAt);
  assert.equal(events.at(-1).actor,'workstation-source');
  assert.equal((await send({kind:'read'})).batches[0].activeMs,0);
  const retried=await send({command:start,source:conflict.source});
  assert.equal(retried.duplicate,true);
  assert.equal(retried.batches[0].status,'paused');
  await send({...conflict,actorRole:'manager'},409);
});

test('post-commit alarm error never claims the accepted start was rejected before writing',async t=>{
  const {source,command,send,db,storage}=await fixture();
  t.after(()=>db.close());
  const batch=randomUUID();
  await send({command:command('dispatch',batch,0,0,0,{requestId:batch,batchQuantity:10})});
  storage.setAlarm=async()=>{throw Object.assign(Error('synthetic alarm failure'),{status:409});};
  const start=command('start',batch,1,10,0,{crewSize:2});
  const result=await send({command:start},409);
  assert.equal(result.code,'workstation_result_unknown');
  const events=db.prepare('SELECT body FROM floor_events WHERE batch_id=? ORDER BY sequence').all(batch).map(row=>JSON.parse(row.body));
  assert.equal(events.filter(event=>event.type==='start').length,1);
  assert.equal(events.at(-1).requestId,start.requestId);
});

test('manager batch summary follows the exact order and never exposes events to other roles',async t=>{
  const {source,command,send,db}=await fixture();
  t.after(()=>db.close());
  const batch=randomUUID();
  await send({command:command('dispatch',batch,0,0,0,{requestId:batch,batchQuantity:10})});
  await send({command:command('start',batch,1,10,0,{crewSize:3})});
  const read=role=>send({kind:'list',ids:[source.id],actorRole:role,erpPlanning:true,includeOrderWork:true,managerBatches:true});
  const summary=await read('manager');
  assert.equal(summary.managerBatches[source.id].length,1);
  assert.equal(summary.managerBatches[source.id][0].crew,3);
  assert.equal(summary.managerBatches[source.id][0].status,'running');
  assert.equal('events' in summary.managerBatches[source.id][0],false);
  await send({kind:'list',ids:[source.id],actorRole:'sales',erpPlanning:true,includeOrderWork:true,managerBatches:true},403);
  const empty=await send({kind:'list',ids:[randomUUID()],actorRole:'vic',erpPlanning:true,includeOrderWork:true,managerBatches:true});
  assert.equal(Object.values(empty.managerBatches).flat().length,0);
});

test('line follows the timed session, survives retry and changes only on restart; mixed shift counts quantity once',async t=>{
  let now=Date.parse('2026-12-14T08:00:00+08:00');
  t.mock.method(Date,'now',()=>now);
  const {source,send,db}=await fixture();t.after(()=>db.close());
  const unit=randomUUID(),original={...source,kind:'assembly',erpStatus:'生產中'};
  const action=(type,expectedVersion,extra={})=>({source:original,actorRole:'production',floorView:true,includeOrderWork:true,
    command:{type,requestId:type==='start'?unit:randomUUID(),workUnitId:unit,expectedVersion,occurredAt:new Date(now).toISOString(),quantityDelta:0,...extra}});
  const start=action('start',0,{crewSize:3,productionLine:'line1'});
  await send(action('start',0,{productionLine:'line4'}),400);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sqlite_master WHERE name=\'floor_batches\'').get().n,0);
  const first=await send(start);
  assert.equal(first.event.lineId,source.productId);
  assert.equal(first.event.stationId,'assembly');
  assert.deepEqual(first.totals.activeLines,['line1']);
  assert.equal((await send(start)).duplicate,true);
  await send(action('start',0,{crewSize:3,productionLine:'line2'}),409);
  await send(action('report',2,{quantityDelta:1,productionLine:'line2'}),400);
  now+=600000;
  const pause=await send(action('pause',2,{pauseReason:'lineChange'}));
  assert.equal(pause.event.productionLine,'line1');
  assert.equal(pause.totals.activeLines,undefined);
  now+=60000;
  const resume=action('resume',3,{crewSize:2,productionLine:'line2'});
  const second=await send(resume);
  assert.deepEqual(second.totals.activeLines,['line2']);
  assert.equal((await send(resume)).duplicate,true);
  await send({...resume,command:{...resume.command,productionLine:'line1'}},409);
  now+=300000;
  const report=action('end_session',4,{quantityDelta:4});
  assert.equal((await send(report)).event.productionLine,'line2');
  const repeated=await send(report);
  assert.equal(repeated.duplicate,true);
  const batch=repeated.batches[0];
  assert.equal(batch.quantity,4);
  assert.equal(batch.staffing.personMs,2400000);
  assert.deepEqual(batch.timing.segments.filter(x=>x.kind==='work').map(x=>x.productionLine),['line1','line2']);
  now+=60000;
  const cp=action('checkpoint',5,{slot:'am',day:'2026-12-14',reportStatus:'paused'});
  await send(cp);await send(cp);
  const summary=await send({kind:'order-summary',source:original,actorRole:'vic'});
  assert.equal(summary.checkpoints.length,1);
  assert.deepEqual(summary.checkpoints[0].productionLines,['line1','line2']);
  assert.equal(summary.checkpoints[0].quantity,4);assert.equal(summary.checkpoints[0].activeMs,900000);
});

test('staffing uses exact working segments and permits later counts without starting the clock',async t=>{
  let now=Date.parse('2026-12-08T08:00:00+08:00');
  t.mock.method(Date,'now',()=>now);
  const {source,send,db}=await fixture();
  const original={...source,planned:60,kind:'assembly',erpStatus:'生產中'};
  const workUnitId=randomUUID();
  const change=(type,version,extra={},requestId=randomUUID())=>({
    kind:'event',source:original,actorRole:'production',floorView:true,erpPlanning:true,
    command:{type,requestId,expectedVersion:version,workUnitId,occurredAt:new Date(now).toISOString(),quantityDelta:0,...extra},
  });
  const start=change('start',0,{crewSize:3},workUnitId);
  assert.equal((await send(start)).batches[0].staffing.current,3);
  await send({...start,command:{...start.command,crewSize:4}},409);
  now+=60*60000;
  await send(change('crew_change',2,{crewSize:0}),400);
  const crew=change('crew_change',2,{crewSize:5});
  const updated=await send(crew);
  assert.equal(updated.batches[0].staffing.current,5);
  assert.equal(updated.batches[0].runningSince,Date.parse(start.command.occurredAt));
  assert.equal((await send(crew)).duplicate,true);
  now+=30*60000;
  const stopped=await send(change('end_session',3,{quantityDeferred:true}));
  assert.equal(stopped.batches[0].activeMs,90*60000);
  assert.equal(stopped.batches[0].staffing.personMs,330*60000);
  assert.equal(stopped.batches[0].quantity,0);
  assert.equal(stopped.event.quantityDeferred,true);
  now+=15*60000;
  const filled=await send(change('report',4,{quantityDelta:60}));
  assert.equal(filled.batches[0].status,'paused');
  assert.equal(filled.batches[0].runningSince,null);
  const finished=await send(change('finish',5));
  assert.equal(finished.batches[0].timing.pausedMs,15*60000);
  const handoff=change('handoff',6,{finishEventId:finished.batches[0].finishEventId});
  handoff.actorRole='manager';handoff.floorView=false;
  assert.equal((await send(handoff)).staffing.observed,5.5);
  assert.equal((await send(handoff)).duplicate,true);
  assert.equal(db.prepare('SELECT count(*) n FROM floor_labor_samples').get().n,1);
  const reread=await send({kind:'read',source:original,actorRole:'production',erpPlanning:true});
  assert.deepEqual(reread.batches[0].staffing,{current:null,last:5,personMs:330*60000,untrackedMs:0});
  assert.equal(reread.staffing.remaining,0);
});

test('staffing quotes use the exact order, planned windows, existing progress and an audited baseline',async t=>{
  const now=Date.parse('2026-12-09T07:00:00+08:00');
  t.mock.method(Date,'now',()=>now);
  const {source,send,db}=await fixture();
  const original={...source,kind:'assembly',planned:1000,erpStatus:'待領料',due:'2026-12-11',writable:false};
  const request=(actorRole,command)=>({kind:'staffing',source:original,actorRole,command});
  const command={type:'staffing-forecast',crewSize:5,scenarioRate:null,postMinutes:60,windows:[
    {from:'2026-12-09T08:00+08:00',to:'2026-12-09T16:00+08:00'},
    {from:'2026-12-10T08:00+08:00',to:'2026-12-10T16:00+08:00'},
    {from:'2026-12-11T08:00+08:00',to:'2026-12-11T16:00+08:00'},
  ]};
  assert.equal((await send(request('production',command))).forecast.rate,null);
  await send(request('warehouse',command),403);
  const baseline={type:'staffing-baseline',requestId:randomUUID(),expectedVersion:0,personMinutes:6,reason:'QA 工時'};
  await send(request('production',baseline),403);
  assert.equal((await send(request('manager',baseline))).staffing.baseline.version,1);
  assert.equal((await send(request('manager',baseline))).duplicate,true);
  await send(request('manager',{...baseline,personMinutes:7}),409);
  await send(request('vic',{...baseline,requestId:randomUUID()}),409);
  const expected=await send(request('production',command));
  assert.equal(expected.forecast.workMinutes,1200);
  assert.equal(expected.forecast.deliveryAt,'2026-12-11T05:00:00.000Z');
  assert.equal(expected.forecast.late,false);
  const noSlots=await send(request('vic',{...command,windows:[]}));
  assert.equal(noSlots.forecast.finishAt,null);
  const less=await send(request('vic',{...command,crewSize:4}));
  assert.equal(less.forecast.missingMinutes,60);
  assert.equal(less.forecast.insufficientByDue,true);
  const late=await send({...request('manager',command),source:{...original,due:'2026-12-11T12:00:00+08:00'}});
  assert.equal(late.forecast.late,true);
  await send(request('production',{...command,windows:[command.windows[0],command.windows[0]]}),400);
  const noQtyChange=db.prepare('SELECT count(*) n FROM floor_events').get().n;
  assert.equal(noQtyChange,0);
  db.prepare('INSERT INTO floor_totals (order_id,body) VALUES (?,?)').run(source.id,JSON.stringify({quantity:100}));
  const afterProgress=await send(request('production',{...command,scenarioRate:5}));
  assert.equal(afterProgress.forecast.remaining,900);
  assert.equal(afterProgress.forecast.workMinutes,900);
  assert.equal(afterProgress.forecast.rateSource,'scenario');
  assert.equal(db.prepare('SELECT count(*) n FROM floor_staffing_baseline_events').get().n,1);
});

test('server stops an unattended clock at 12 hours and confirms exact elapsed time and quantity once',async t=>{
  let now=Date.parse('2026-12-08T08:00:00+08:00');
  t.mock.method(Date,'now',()=>now);
  const {source,command,send,storage,db}=await fixture();
  const {runWorkstationClocks}=await import('../erp-workstation-core.mjs');
  const unit=randomUUID();
  const alarms=[];
  storage.setAlarm=async deadline=>alarms.push(deadline);
  const start=command('start',unit,0,0,0,{requestId:unit});
  const input={source:{...source,kind:'assembly',erpStatus:'待排程'},actorRole:'production',floorView:true};
  assert.equal((await send({...input,command:start})).batches[0].status,'running');
  const due=Date.parse(start.occurredAt)+12*3600000;
  assert.equal(alarms.at(-1),due);
  now=due-1;
  await runWorkstationClocks(storage,now);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM floor_events').get().n,2);
  now=due+30*60000;
  await runWorkstationClocks(storage,now);
  await runWorkstationClocks(storage,now);
  const stalled=await send({...input,kind:'read'});
  assert.equal(stalled.batches[0].timeout.stoppedAt,new Date(due).toISOString());
  assert.equal(stalled.batches[0].status,'review');
  assert.equal(stalled.batches[0].quantity,0);
  assert.equal(stalled.batches[0].activeMs,0);
  await send({...input,command:command('end_session',unit,2,45000,4)},409);
  const end=command('confirm_timeout',unit,3,45000,4,{actualEndAt:new Date(Date.parse(start.occurredAt)+3*3600000).toISOString()});
  const approved=await send({...input,command:end});
  assert.equal(approved.batches[0].status,'paused');
  assert.equal(approved.totals.quantity,4);
  assert.equal(approved.batches[0].activeMs,3*3600000);
  assert.equal((await send({...input,command:end})).duplicate,true);
  now+=180000;
  await send({...input,command:command('resume',unit,4,45100)});
  const done=await send({...input,command:command('end_session',unit,5,45150,6)});
  assert.equal(done.batches[0].status,'done');
  assert.equal(done.totals.quantity,10);
  assert.equal(done.batches[0].timing.state,'complete');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM floor_clock_deadlines').get().n,0);
});

test('protects exact source, atomically limits split quantities and replays original dispatch',async()=>{
  const {source,command,send}=await fixture();
  const id=randomUUID(),dispatch=command('dispatch',id,0,0,0,{requestId:id,batchQuantity:6});
  await send({actorRole:'viewer',command:dispatch},403);
  await send({source:{...source,writable:false,block:'待領料'},command:dispatch},409);
  assert.equal((await send({kind:'read'})).batches.length,0);
  const first=await send({command:dispatch});
  assert.equal(first.batches[0].status,'ready');
  assert.equal((await send({command:dispatch})).duplicate,true);
  await send({command:{...dispatch,batchQuantity:7}},409);
  assert.equal((await send({kind:'read',source:{...source,id:randomUUID()}})).batches.length,0);
  const other=randomUUID();
  await send({command:command('dispatch',other,0,10,0,{requestId:other,batchQuantity:5})},409);
  const start=command('start',id,1,10);
  await send({source:{...source,pickingId:randomUUID()},command:start},409);
  await send({command:start});
  assert.equal((await send({kind:'read'})).batches[0].status,'running');
});

test('records net and paused time, deduplicates reports and hands off exactly one sample',async()=>{
  const {source,command,send,db}=await fixture();
  const id=randomUUID();
  await send({command:command('dispatch',id,0,0,0,{requestId:id,batchQuantity:10})});
  await send({command:command('start',id,1,10)});
  const report=command('report',id,2,20,4);
  assert.equal((await send({command:report})).totals.quantity,4);
  assert.equal((await send({command:report})).totals.quantity,4);
  await send({command:command('pause',id,3,30,0,{pauseReason:'handoff'})});
  await send({command:command('resume',id,4,50)});
  await send({command:command('report',id,5,60,7)},400);
  await send({command:command('report',id,5,60,6)});
  const finish=(await send({command:command('finish',id,6,70)})).event;
  const handoff=command('handoff',id,7,80,0,{finishEventId:finish.eventId});
  const receipt=await send({command:handoff});
  assert.deepEqual(receipt.totals,{allocated:10,quantity:10,handedOff:10,started:true});
  assert.equal(receipt.batches[0].timing.activeMs,40000);
  assert.equal(receipt.batches[0].timing.pausedMs,20000);
  assert.equal(receipt.batches[0].estimate.sampleCount,1);
  assert.equal((await send({source:{...source,writable:false},command:handoff})).duplicate,true);
  assert.equal(db.prepare('SELECT count(*) n FROM floor_samples').get().n,1);
  const list=await send({kind:'list',ids:[source.id]});
  assert.equal(list.totals[source.id].handedOff,10);
  assert.deepEqual((await send({kind:'list',ids:[randomUUID()]})).totals,{});
});

test('calendar finish needs a confirmed window, enough history and a running batch',async()=>{
  const {source,command,send,db}=await fixture();
  const id=randomUUID(),windowFrom=new Date(Date.now()-60000).toISOString(),windowTo=new Date(Date.now()+3600000).toISOString();
  await send({command:command('dispatch',id,0,0,0,{requestId:id,batchQuantity:10,windowFrom,windowTo})});
  for(let i=0;i<5;i++){
    db.prepare('INSERT INTO floor_samples VALUES (?,?,?,?,?)').run(randomUUID(),source.productId,'assembly',60000,Date.now());
  }
  const running=await send({command:command('start',id,1,10)});
  assert.equal(running.batches[0].estimate.workMs,600000);
  assert.ok(running.batches[0].estimate.finishAt);
  const pause=await send({command:command('pause',id,2,20,0,{pauseReason:'materials'})});
  assert.equal(pause.batches[0].estimate.workMs,600000);
  assert.equal(pause.batches[0].estimate.finishAt,null);
});

test('ERP daily target and direct customer reporting use the formal issue gate',async()=>{
  const {source,command,send,db}=await fixture();
  const customer={...source,kind:'overseas',customerProduction:true,pickingId:null,erpStatus:'待排程'};
  const request={erpPlanning:true,actorRole:'production',source:customer};
  const day=new Date(Date.now()+8*3600000).toISOString().slice(0,10),id=randomUUID();
  const start=command('start',id,0,10,0,{requestId:id});
  await send({...request,command:start},409);
  const plan=command('daily-plan',randomUUID(),0,0,0,{day,target:6,planVersion:0,materialsReady:true});
  await send({...request,erpPlanning:false,command:plan},403);
  await send({...request,command:{...plan,materialsReady:false}},400);
  const stored=await send({...request,command:plan});
  assert.equal(stored.customerReady,false);
  assert.equal(stored.daily.target,6);
  assert.equal((await send({...request,command:plan})).duplicate,true);
  await send({...request,command:{...plan,requestId:randomUUID(),target:8}},409);
  await send({...request,command:start},409);
  customer.formalIssue=true;
  await send({...request,command:start});
  const report=command('report',id,2,20,4,{workNote:'開始組裝外銷品項'});
  const progress=await send({...request,command:report});
  assert.equal(progress.totals.quantity,4);
  assert.equal(progress.daily.target,6);
  assert.equal(progress.batches[0].job.source.productionOrderId,source.id);
  assert.equal(progress.batches[0].job.source.pickingId,null);
  const summary=await send({kind:'order-summary',source:{id:customer.id},actorRole:'viewer'});
  assert.equal(summary.orderId,customer.id);
  assert.equal(summary.hasActivity,true);
  assert.equal(summary.total.quantity,progress.totals.quantity);
  assert.equal(summary.daily.target,progress.daily.target);
  assert.equal(summary.daily.quantity,progress.daily.quantity);
  assert.equal('plan' in summary.daily,false);
  const empty=await send({kind:'order-summary',source:{id:randomUUID()},actorRole:'viewer'});
  assert.equal(empty.hasActivity,false);
  assert.deepEqual(empty.checkpoints,[]);
  assert.equal(empty.shiftReports.am.state,'not-required');
  assert.equal(empty.shiftReports.pm.state,'not-required');
  await send({kind:'order-summary',source:{id:customer.id},actorRole:'floor'},403);
  assert.equal((await send({...request,command:report})).totals.quantity,4);
  await send({...request,source:{...customer,planned:11},command:command('report',id,3,30,1)},409);
  await send({...request,source:{...customer,writable:false,erpStatus:'待檢驗'},command:command('report',id,3,30,1)},409);
  assert.equal(db.prepare('SELECT count(*) n FROM floor_daily_plans').get().n,1);
});

test('sales order and its linked assembly display one execution and cannot report twice',async t=>{
  let now=Date.parse('2026-12-07T11:05:00+08:00');
  t.mock.method(Date,'now',()=>now);
  const {source,command,send}=await fixture();
  const assembly={...source,kind:'assembly',number:'QA-ASSEMBLY',erpStatus:'生產中'};
  const customer={...source,id:randomUUID(),kind:'domestic',customerProduction:true,pickingId:null,erpStatus:'待排程'};
  const params={erpPlanning:true,actorRole:'production',source:customer};
  const unit=randomUUID(),setLink=command('link-assembly',unit,0,0,0,{assemblyId:assembly.id});
  await send({...params,command:setLink,linkedOrder:{...assembly,planned:99}},409);
  assert.equal((await send({...params,command:setLink,linkedOrder:assembly})).linkedAssembly.id,assembly.id);
  assert.equal((await send({...params,command:setLink,linkedOrder:assembly})).duplicate,true);
  await send({...params,source:{...customer,id:randomUUID()},command:{...setLink,requestId:randomUUID()},linkedOrder:assembly},409);
  const batch=randomUUID();
  await send({source:assembly,command:command('dispatch',batch,0,0,0,{requestId:batch,batchQuantity:10})});
  await send({source:assembly,command:command('start',batch,1,10)});
  await send({source:assembly,command:command('report',batch,2,20,3,{workNote:'已組立三件'})});
  await send({source:assembly,command:command('checkpoint',batch,3,30,0,{
    day:'2026-12-07',slot:'am',reportStatus:'working',
  })});
  await send({...params,command:command('report',batch,3,30,1)},409);
  const read=await send({...params,kind:'read'});
  assert.equal(read.linkedQuantity,3);
  assert.equal(read.batches.length,0);
  const linkedSummary=await send({kind:'order-summary',source:{id:customer.id},actorRole:'sales'});
  const assemblySummary=await send({kind:'order-summary',source:{id:assembly.id},actorRole:'production'});
  assert.equal(linkedSummary.assemblyNumber,assembly.number);
  assert.equal(linkedSummary.total.quantity,read.linkedQuantity);
  assert.equal(linkedSummary.total.quantity,assemblySummary.total.quantity);
  assert.equal(linkedSummary.total.activeMs-Date.parse(linkedSummary.readAt),assemblySummary.total.activeMs-Date.parse(assemblySummary.readAt));
  assert.equal(linkedSummary.total.pausedMs,assemblySummary.total.pausedMs);
  assert.deepEqual(linkedSummary.checkpoints,assemblySummary.checkpoints);
  assert.deepEqual(linkedSummary.shiftReports,assemblySummary.shiftReports);
  assert.equal(linkedSummary.checkpoints.length,1);
  assert.equal(linkedSummary.checkpoints[0].content,'已組立三件');
  const list=await send({kind:'list',erpPlanning:true,ids:[assembly.id,customer.id]});
  assert.equal(list.totals[assembly.id].quantity,3);
  assert.equal(list.totals[customer.id].quantity,3);
  assert.equal(list.links[customer.id].id,assembly.id);
  now=Date.parse('2026-12-07T16:31:00+08:00');
  const overdue=await send({kind:'order-overdue',actorRole:'sales',ids:[customer.id,assembly.id,randomUUID(),customer.id]});
  assert.deepEqual(overdue.orders,[{id:customer.id,slots:['pm']},{id:assembly.id,slots:['pm']}]);
  await send({kind:'order-overdue',actorRole:'floor',ids:[customer.id]},403);
});

test('activation is single device, safely retried and revocable without changing the report actor',async()=>{
  const {source,command,send,db}=await fixture();
  const id=randomUUID(),inviteDigest='1'.repeat(64),digest='2'.repeat(64),unit=randomUUID();
  const create={kind:'access-create',id,digest:inviteDigest,label:'QA 作業員'};
  const activate={kind:'access-activate',actorRole:'floor-invite',inviteDigest,deviceDigest:digest};
  await send(create,403);
  await send({...create,actorRole:'manager'});
  assert.equal((await send({actorRole:'manager',kind:'access-list'})).grants[0].state,'pending');
  await send({actorRole:'floor',digest:inviteDigest,kind:'access-check'},401);
  await send({...activate,deviceDigest:inviteDigest},400);
  const activated=await send(activate);
  assert.equal(activated.grant.id,id);
  assert.ok(activated.grant.expires_at>Date.now()+29*86400000);
  assert.deepEqual(await send(activate),activated);
  await send({...activate,deviceDigest:'3'.repeat(64)},401);
  assert.deepEqual((await send({actorRole:'manager',kind:'access-list'})).grants.map(row=>row.state),['active']);
  const floor={actorRole:'floor',digest};
  assert.equal((await send({...floor,kind:'access-check'})).grant.label,'QA 作業員');
  assert.deepEqual((await send({...floor,kind:'read'})).batches,[]);
  await send({...floor,kind:'access-list'},403);
  await send({...floor,kind:'access-revoke',id},403);
  const dispatch=command('dispatch',unit,0,0,0,{requestId:unit,batchQuantity:10});
  await send({...floor,command:dispatch},403);
  await send({command:dispatch});
  const started=await send({...floor,command:command('start',unit,1,10)});
  assert.deepEqual(started.event.actorAccess,{id,label:'QA 作業員'});
  await send({...floor,command:command('correct',unit,2,20)},403);
  const report=command('report',unit,2,20,4);
  assert.equal((await send({...floor,command:report})).totals.quantity,4);
  assert.equal((await send({...floor,command:report})).duplicate,true);
  const other=randomUUID(),otherInvite='4'.repeat(64),otherHash='3'.repeat(64);
  await send({...create,actorRole:'vic',id:other,digest:otherInvite,label:'換班人員'});
  await send({...activate,inviteDigest:otherInvite,deviceDigest:otherHash});
  await send({...floor,digest:otherHash,command:report},409);
  await send({kind:'access-revoke',actorRole:'manager',id});
  await send({...floor,command:report},401);
  await send({...floor,kind:'access-check'},401);
  await send(activate,401);
  db.prepare('UPDATE floor_access SET expires_at=? WHERE id=?').run(Date.now()-200,other);
  await send({...floor,digest:otherHash,kind:'access-check'},401);
});

test('first operator start creates a single full batch only after valid picking, atomically and with one receipt',async()=>{
  const {source,command,send,run,db}=await fixture();
  await send({kind:'list'});
  const floor={actorRole:'floor',digest:'8'.repeat(64)};
  db.prepare('INSERT INTO floor_access (id,digest,label,created_at,expires_at,creator) VALUES (?,?,?,?,?,?)')
    .run(randomUUID(),floor.digest,'QA 作業員',Date.now(),Date.now()+3600000,'manager');
  const unit=randomUUID(),other=randomUUID();
  const start=command('start',unit,0,10,0,{requestId:unit,batchQuantity:3});
  assert.deepEqual((await send({...floor,kind:'read'})).batches,[]);
  await send({...floor,source:{...source,writable:false},command:start},409);
  await send({...floor,command:{...start,quantityDelta:2}},400);
  assert.equal(db.prepare('SELECT count(*) n FROM floor_batches').get().n,0);
  const competing=command('start',other,0,11,0,{requestId:other});
  const responses=await Promise.all([run({...floor,command:start}),run({...floor,command:competing})]);
  assert.deepEqual(responses.map(response=>response.status).sort(),[200,409]);
  const winner=responses[0].ok?start:competing;
  const result=await responses.find(response=>response.ok).json();
  assert.equal(result.batches[0].job.quantity,source.planned);
  assert.equal(result.batches[0].events[0].automatic,true);
  assert.equal(result.batches[0].status,'running');
  assert.equal(result.event.actorAccess.label,'QA 作業員');
  assert.equal((await send({...floor,source:{...source,writable:false},command:winner})).duplicate,true);
  await send({...floor,command:{...winner,expectedVersion:1}},409);
  assert.equal(db.prepare('SELECT count(*) n FROM floor_batches').get().n,1);
  assert.equal(db.prepare('SELECT count(*) n FROM floor_events').get().n,2);
});

test('a new ERP batch has the same reporting slots before and after readback',async t=>{
  t.mock.method(Date,'now',()=>Date.parse('2026-12-07T09:00:00+08:00'));
  const {command,send}=await fixture();
  const id=randomUUID(),actorRole='production';
  const result=await send({actorRole,erpPlanning:true,command:command('start',id,0,1,0,{requestId:id})});
  const options=[{day:'2026-12-07',slots:['am']}];
  assert.deepEqual(result.batches[0].checkpointOptions,options);
  const refreshed=await send({kind:'read',actorRole,erpPlanning:true});
  assert.deepEqual(refreshed.batches[0].checkpointOptions,options);
});

test('pending invitation expiration and revocation leave the device unactivated',async()=>{
  const {send,db}=await fixture();
  for(const revoked of [true,false]){
    const id=randomUUID(),digest=(revoked?'1':'2').repeat(64);
    await send({kind:'access-create',id,digest,label:'QA 裝置',actorRole:'manager'});
    if(revoked)await send({kind:'access-revoke',id,actorRole:'manager'});
    else db.prepare('UPDATE floor_invites SET expires_at=? WHERE id=?').run(Date.now()-200,id);
    await send({kind:'access-activate',actorRole:'floor-invite',inviteDigest:digest,deviceDigest:'3'.repeat(64)},401);
  }
  assert.equal(db.prepare('SELECT count(*) n FROM floor_access').get().n,0);
  assert.equal((await send({kind:'access-list',actorRole:'manager'})).grants.length,0);
});

test('ERP links active non-Shopee orders and omits closed or imported Shopee orders',()=>{
  const html=readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const functions=html.slice(html.indexOf('function isShopeeProductionOrder('),html.indexOf('function resolveOrderPickPlan('));
  const context=vm.createContext({});
  vm.runInContext(functions,context);
  const id=randomUUID(),order={id,orderType:'半成品',status:'待排程'};
  const link=context.floorWorkOrderLink(order);
  assert.ok(link.includes('/workstation/?order='+id));
  assert.equal(context.floorWorkOrderLink({...order,status:'生產中'}),link);
  assert.equal(context.floorWorkOrderLink({...order,status:'待檢驗'}),link);
  assert.equal(context.floorWorkOrderLink({...order,orderType:'國外',matCode:'S-SELLABLE'}),'');
  assert.match(context.floorWorkOrderLink({...order,orderType:'國內'}),/生管進度/);
  assert.equal(context.floorWorkOrderLink({...order,orderType:'蝦皮'}),'');
  assert.equal(context.floorWorkOrderLink({...order,orderType:'',matCode:'S-LEGACY'}),'');
  assert.equal(context.floorWorkOrderLink({...order,status:'已完成'}),'');
  assert.equal(context.floorWorkOrderLink({...order,id:'not-an-order-id'}),'');
});

test('ERP production role can start and report but cannot dispatch, manage access, or hand off',async()=>{
  const {command,send,source}=await fixture();
  const actorRole='production',unit=randomUUID();
  await send({kind:'access-list',actorRole},403);
  await send({actorRole,command:command('dispatch',unit,0,0,0,{requestId:unit,batchQuantity:source.planned})},403);
  const start=command('start',unit,0,5,0,{requestId:unit});
  assert.equal((await send({actorRole,command:start})).event.actor,'production');
  await send({actorRole,command:command('report',unit,2,10,source.planned)});
  const finish=(await send({actorRole,command:command('finish',unit,3,15)})).event;
  await send({actorRole,command:command('handoff',unit,4,20,0,{finishEventId:finish.eventId})},403);
});

test('morning and afternoon receipts preserve content, count each piece once and separate actual work and waiting',async t=>{
  let now=Date.parse('2026-12-07T08:30:00+08:00');
  t.mock.method(Date,'now',()=>now);
  const {source,command,send,db}=await fixture();
  const unit=randomUUID(),actorRole='production';
  await send({command:command('dispatch',unit,0,0,0,{requestId:unit,batchQuantity:10})});
  await send({actorRole,command:command('start',unit,1,10,0,{workNote:'裝配本體'})});
  await send({actorRole,command:command('pause',unit,2,20,0,{pauseReason:'materials'})});
  await send({actorRole,command:command('resume',unit,3,40)});
  await send({actorRole,command:command('report',unit,4,50,4,{workNote:'裝配前四件'})});
  const readShifts=async(erpStatus=undefined)=>(await send({kind:'order-summary',source:{id:source.id,erpStatus},actorRole:'sales'})).shiftReports;
  now=Date.parse('2026-12-07T11:30:00+08:00');
  let shifts=await readShifts();
  const overdue=()=>send({kind:'order-overdue',actorRole:'sales',ids:[source.id,randomUUID()]});
  assert.deepEqual((await overdue()).orders,[]);
  assert.deepEqual(shifts.am,{state:'pending',required:1,confirmed:0,dueAt:'2026-12-07T03:30:00.000Z'});
  assert.equal(shifts.pm.state,'upcoming');
  now=Date.parse('2026-12-07T11:35:00+08:00');
  assert.equal((await readShifts()).am.state,'overdue');
  assert.deepEqual((await overdue()).orders,[{id:source.id,slots:['am']}]);
  const am=command('checkpoint',unit,5,0,1,{day:'2026-12-07',slot:'am',reportStatus:'working',workNote:'上午完成本體'});
  const rep=await send({actorRole,command:am});
  const morning=rep.batches[0].checkpoints[0];
  assert.equal(morning.quantity,5);
  assert.equal(morning.cumulative,5);
  assert.equal(morning.pausedMs,20000);
  assert.ok(morning.activeMs>0);
  assert.equal(morning.late,true);
  assert.equal(morning.note,'上午完成本體');
  assert.deepEqual(morning.workNotes,['裝配本體','裝配前四件','上午完成本體']);
  assert.equal(rep.batches[0].events.at(-1).workNote,'上午完成本體');
  assert.equal((await readShifts()).am.state,'reported');
  assert.deepEqual((await overdue()).orders,[]);
  assert.equal((await send({actorRole,command:am})).duplicate,true);
  await send({actorRole,command:{...am,workNote:'已更改'}},409);
  await send({actorRole,command:{...am,requestId:randomUUID()}},409);
  assert.equal(db.prepare('SELECT count(*) n FROM floor_events').get().n,6);
  const board=await send({actorRole,kind:'list',ids:[source.id]});
  assert.deepEqual(board.reporting[source.id],{due:1,confirmed:1,slots:{am:{due:1,confirmed:1},pm:{due:0,confirmed:0}},qc:0});
  now=Date.parse('2026-12-07T15:30:00+08:00');
  assert.equal((await readShifts()).pm.state,'pending');
  assert.equal((await readShifts('已完成')).pm.state,'not-required');
  await send({kind:'qc-config',actorRole:'manager',command:{afternoon:'15:00'}});
  shifts=await readShifts();
  assert.deepEqual(shifts.pm,{state:'overdue',required:1,confirmed:0,dueAt:'2026-12-07T07:00:00.000Z'});
  assert.deepEqual((await overdue()).orders,[{id:source.id,slots:['pm']}]);
  const pm=command('checkpoint',unit,6,0,3,{day:'2026-12-07',slot:'pm',reportStatus:'working',workNote:'下午組裝'});
  const end=await send({actorRole,command:pm});
  assert.equal(end.batches[0].checkpoints[0].quantity,3);
  assert.equal(end.batches[0].checkpoints[0].cumulative,8);
  assert.equal(end.batches[0].checkpoints[0].pausedMs,0);
  assert.equal(end.totals.quantity,8);
  const archived=await send({kind:'read',source:{...source,writable:false}});
  assert.equal(archived.batches[0].checkpoints.length,2);
  const rowsBefore=[...db.prepare('SELECT body FROM floor_checkpoints ORDER BY slot').all()];
  const summary=await send({kind:'order-summary',source:{id:source.id},actorRole:'sales'});
  assert.equal(summary.total.quantity,8);
  assert.equal(summary.shiftReports.pm.state,'reported');
  assert.deepEqual(summary.checkpoints,archived.batches[0].checkpoints.map(receipt=>({
    batch:1,day:receipt.day,slot:receipt.slot,confirmedAt:receipt.confirmedAt,quantity:receipt.quantity,
    activeMs:receipt.activeMs,pausedMs:receipt.pausedMs,content:receipt.note,
  })));
  assert.deepEqual([...db.prepare('SELECT body FROM floor_checkpoints ORDER BY slot').all()],rowsBefore);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM floor_events').get().n,7);
});

test('shift status counts remaining batches and skips work finished before a later shift',async t=>{
  let now=Date.parse('2026-12-07T09:00:00+08:00');
  t.mock.method(Date,'now',()=>now);
  const {source,command,send}=await fixture();
  const units=[randomUUID(),randomUUID()];
  for(const unit of units){
    await send({command:command('dispatch',unit,0,0,0,{requestId:unit,batchQuantity:5})});
    await send({command:command('start',unit,1,10)});
  }
  const [first,second]=units;
  await send({command:command('report',first,2,20,5)});
  await send({command:command('finish',first,3,30)});
  await send({command:command('checkpoint',first,4,40,0,{day:'2026-12-07',slot:'am',reportStatus:'finished'})});
  now=Date.parse('2026-12-07T13:30:00+08:00');
  const {shiftReports}=await send({kind:'order-summary',source:{id:source.id}});
  assert.deepEqual(shiftReports.am,{state:'overdue',required:2,confirmed:1,dueAt:'2026-12-07T03:30:00.000Z'});
  assert.deepEqual(shiftReports.pm,{state:'pending',required:1,confirmed:0,dueAt:'2026-12-07T08:30:00.000Z'});
  const list=await send({kind:'list',ids:[source.id]});
  assert.deepEqual(list.reporting[source.id].slots,{am:{due:2,confirmed:1},pm:{due:1,confirmed:0}});
  assert.equal((await send({command:command('checkpoint',second,2,50,0,{day:'2026-12-07',slot:'am',reportStatus:'waiting'})})).batches.length,2);
  assert.equal((await send({kind:'order-summary',source:{id:source.id}})).shiftReports.am.state,'reported');
});

test('previous-day overdue reports remain date-addressable until the exact shift is filed',async t=>{
  let now=Date.parse('2026-12-07T09:00:00+08:00');
  t.mock.method(Date,'now',()=>now);
  const {source,command,send,db}=await fixture();
  const unit=randomUUID();
  await send({command:command('dispatch',unit,0,0,0,{requestId:unit,batchQuantity:10})});
  await send({command:command('start',unit,1,10)});
  await send({command:command('report',unit,2,20,3)});
  now=Date.parse('2026-12-07T17:00:00+08:00');
  await send({command:command('pause',unit,3,28800,0,{pauseReason:'handoff'})});
  now=Date.parse('2026-12-08T08:00:00+08:00');
  await send({command:command('resume',unit,4,82800)});
  const readHistory=()=>send({kind:'order-overdue',history:true,actorRole:'sales',ids:[source.id,randomUUID()]});
  const history=await readHistory();
  assert.equal(history.days.length,8);
  assert.deepEqual(history.days.slice(0,2),['2026-12-08','2026-12-07']);
  assert.equal(history.days.at(-1),'2026-12-01');
  assert.deepEqual(history.orders,[{id:source.id,overdue:[{day:'2026-12-07',slot:'am'},{day:'2026-12-07',slot:'pm'}]}]);
  assert.deepEqual((await send({kind:'order-overdue',actorRole:'sales',ids:[source.id]})).orders,[]);
  const detail=()=>send({kind:'order-summary',actorRole:'sales',reportDay:'2026-12-07',source:{id:source.id}});
  assert.equal((await detail()).selectedReport.shifts.pm.state,'overdue');
  assert.equal((await detail()).shiftReports.am.state,'pending');
  const embedded=()=>send({kind:'read',erpPlanning:true,actorRole:'production'});
  const savedOptions=(await embedded()).batches[0].checkpointOptions;
  assert.deepEqual(savedOptions,[{day:'2026-12-08',slots:['am']},{day:'2026-12-07',slots:['am','pm']}]);
  const fill=command('checkpoint',unit,5,82800,0,{day:'2026-12-07',slot:'pm',reportStatus:'working'});
  await send({command:{...fill,expectedVersion:2}},409);
  await send({command:{...fill,quantityDelta:1}},409);
  await send({command:fill});
  assert.equal((await send({command:fill})).duplicate,true);
  assert.equal((await send({source:{...source,erpStatus:'已完成'},command:fill})).duplicate,true);
  await send({source:{...source,erpStatus:'已完成'},command:{...fill,slot:'am',requestId:randomUUID()}},409);
  await send({command:{...fill,requestId:randomUUID()}},409);
  assert.deepEqual((await embedded()).batches[0].checkpointOptions,[
    {day:'2026-12-08',slots:['am']},{day:'2026-12-07',slots:['am']},
  ]);
  assert.equal((await detail()).selectedReport.shifts.pm.state,'reported');
  assert.deepEqual((await readHistory()).orders,[{id:source.id,overdue:[{day:'2026-12-07',slot:'am'}]}]);
  assert.equal((await send({kind:'order-summary',reportDay:'2026-11-30',source:{id:source.id}})).selectedReport,null);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM floor_events').get().n,5);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM floor_checkpoints').get().n,1);
});

test('scheduled QC draws only configured running batches and keeps failure, recheck and no-stock workflow separate',async t=>{
  const now=Date.parse('2026-12-07T10:00:00+08:00');
  t.mock.method(Date,'now',()=>now);
  const {source,command,send,db}=await fixture();
  const unit=randomUUID();
  await send({command:command('dispatch',unit,0,0,0,{requestId:unit,batchQuantity:10})});
  await send({command:command('start',unit,1,10)});
  await send({command:command('report',unit,2,20,6)});
  const orders=[{id:source.id,number:'TEST-ASSEMBLY',productId:source.productId,planned:source.planned}];
  const draw={kind:'qc-draw',actorRole:'qc-cron',orders};
  assert.equal((await send({kind:'qc-armed',actorRole:'qc-cron'})).armed,false);
  assert.equal((await send(draw)).task,null);
  const rule={kind:'qc-rule',actorRole:'qc',command:{sku:source.sku,instruction:'按核准工序確認外觀',sampleCount:3,indexed:true,enabled:true}};
  await send({...rule,actorRole:'production'},403);
  await send(rule);
  assert.equal((await send({kind:'qc-armed',actorRole:'qc-cron'})).armed,true);
  const {task}=await send(draw);
  assert.equal(task.orderId,source.id);
  assert.equal(task.samplePositions.length,3);
  assert.equal(new Set(task.samplePositions).size,3);
  assert.ok(task.samplePositions.every(n=>n>=1&&n<=6));
  assert.equal((await send(draw)).task,null);
  const finish={kind:'qc-complete',actorRole:'qc'};
  const fail={id:task.id,requestId:randomUUID(),result:'fail',tested:3,bad:1,note:'一件外觀異常'};
  await send({...finish,command:{...fail,note:''}},400);
  assert.equal((await send({...finish,command:fail})).task.status,'issue');
  assert.equal((await send({...finish,command:fail})).duplicate,true);
  const board=await send({kind:'list',ids:[source.id]});
  assert.equal(board.reporting[source.id].qc,1);
  const pass={id:task.id,requestId:randomUUID(),result:'pass',tested:3,bad:0,note:'處置後複驗'};
  assert.equal((await send({...finish,command:pass})).task.status,'resolved');
  const work=await send({kind:'read'});
  assert.equal(work.qcTasks[0].attempts[1].recheck,true);
  assert.equal(work.batches[0].status,'running');
  assert.equal(work.batches[0].quantity,6);
  assert.equal(db.prepare('SELECT count(*) n FROM floor_events').get().n,3);
  assert.equal(db.prepare('SELECT count(*) n FROM floor_samples').get().n,0);
});

test('a late accepted production event rolls forward without changing an earlier checkpoint',async t=>{
  let now=Date.parse('2026-12-07T10:00:00+08:00');
  t.mock.method(Date,'now',()=>now);
  const {command,send}=await fixture(),unit=randomUUID(),actorRole='production';
  await send({command:command('dispatch',unit,0,0,0,{requestId:unit,batchQuantity:10})});
  await send({actorRole,command:command('start',unit,1,10)});
  const am=command('checkpoint',unit,2,0,0,{day:'2026-12-07',slot:'am',reportStatus:'working'});
  assert.equal((await send({actorRole,command:am})).batches[0].checkpoints[0].quantity,0);
  now=Date.parse('2026-12-07T14:00:00+08:00');
  const report=await send({actorRole,command:command('report',unit,2,40,4)});
  const pm=command('checkpoint',unit,3,0,0,{day:'2026-12-07',slot:'pm',reportStatus:'working'});
  const batch=(await send({actorRole,command:pm})).batches[0];
  assert.equal(batch.checkpoints[0].quantity,4);
  assert.deepEqual(batch.checkpoints[0].reportIds,[report.event.eventId]);
  assert.equal(batch.checkpoints[1].quantity,0);
});

test('approved SKU frequency caps the random draw separately from the overall shift budget',async t=>{
  const now=Date.parse('2026-12-07T10:00:00+08:00');
  t.mock.method(Date,'now',()=>now);
  const {source,command,send}=await fixture();
  const sources=[source,{...source,id:randomUUID()}];
  for(const original of sources){
    const unit=randomUUID();
    await send({source:original,command:command('dispatch',unit,0,0,0,{requestId:unit,batchQuantity:10})});
    await send({source:original,command:command('start',unit,1,10)});
    await send({source:original,command:command('report',unit,2,20,5)});
  }
  await send({kind:'qc-config',actorRole:'qc',command:{qcLimit:3}});
  const rule={sku:source.sku,instruction:'查核外觀',sampleCount:2,shiftLimit:1,enabled:true};
  await send({kind:'qc-rule',actorRole:'qc',command:rule});
  const orders=sources.map(o=>({id:o.id,productId:o.productId,planned:o.planned}));
  const draw={kind:'qc-draw',actorRole:'qc',orders,command:{requestId:randomUUID()}};
  const first=await send(draw);
  assert.ok(first.task);
  assert.deepEqual(await send(draw),{task:first.task,duplicate:true});
  const next={...draw,command:{requestId:randomUUID()}};
  assert.equal((await send(next)).task,null);
  await send({kind:'qc-rule',actorRole:'qc',command:{...rule,shiftLimit:2}});
  const added=await send(next);
  assert.notEqual(added.task.batchId,first.task.batchId);
  assert.equal(added.task.rule.shiftLimit,2);
});

test('worker denies anonymous and disallowed role requests and keeps exact order and picking validation read-only',async()=>{
  const {workstationId,workstationRoles,orderProgressRoles,floorActions,orderWorkActions}=await import('../erp-workstation-core.mjs');
  const source=readFileSync(path.join(__dirname,'..','cloudflare-worker-green-wave-c22f-FULL-UPDATED.js'),'utf8');
  const code=source.slice(source.indexOf('function workstationArrivals('),source.indexOf('async function erpBoardSummary('));
  const orderId=randomUUID(),db=randomUUID(),productId=randomUUID(),pickId=randomUUID(),org=randomUUID();
  const page={object:'page',id:orderId,parent:{database_id:db},properties:{
    '訂單號':{title:[{plain_text:'SFG-ISOLATED'}]},'訂單類型':{select:{name:'半成品'}},
    '狀態':{select:{name:'生產中'}},'訂購數量':{number:10},'成品':{relation:[{id:productId}]},
  }};
  let picked=6,pickQuantity=10,includeArchived=false,stored,allowFloor=false,sourceReads=0,materialReads=0,startStatusRace=false;
  const context=vm.createContext({
    Response, URL, AbortSignal, workstationId,workstationRoles,orderProgressRoles,floorActions,orderWorkActions,crypto,TextEncoder,Uint8Array,
    supplyOutlookIndex:async()=>new Map(),supplyForOrder:()=>[],
    BOARD_DB:{orders:db},canonicalNotionId:v=>String(v||'').replace(/-/g,'').toLowerCase(),
    sha256Short:async value=>require('node:crypto').createHash('sha256').update(value).digest('hex').slice(0,24),
    propSelect:(p,key)=>p[key]?.select?.name||'',propDate:()=>'',cleanText:v=>String(v||'').trim(),cleanSku:v=>String(v||'').trim().toUpperCase(),
    erpClientAuthorized:async req=>req.headers.has('Authorization'),
    unauthorizedErpClient:()=>Response.json({error:'auth'},{status:401}),erpBearerToken:()=>'<test>',
    corderRecoveryNotion:async (_token,id,patch)=>{
      sourceReads++;
      if(id!==orderId)throw Object.assign(Error(),{notionStatus:404});
      if(startStatusRace)assert.equal(patch,undefined);
      if(startStatusRace&&stored?.kind==='event'){
        return {...page,properties:{...page.properties,'狀態':{select:{name:'取消'}}}};
      }
      return page;
    },
    fetch:async (_url,opts)=>{
      const filters=JSON.parse(opts.body).filter.or;
      if(filters[0].rich_text){
        assert.ok(filters.every(item=>item.property==='業務備註'));
        const linked={...page,id:randomUUID(),properties:{...page.properties,
          '業務備註':{rich_text:[{plain_text:'缺料來源訂單：DOM-TEST ['+orderId+']'}]}}};
        return Response.json({results:[linked,page],has_more:false});
      }
      const statuses=filters.map(item=>item.select.equals);
      assert.deepEqual(statuses,['待領料','待排程','生產中','待檢驗','待出貨',...statuses.filter(status=>status==='待品檢')]);
      const closed={...page,id:randomUUID(),properties:{...page.properties,'狀態':{select:{name:'已完成'}}}};
      const shopee={...page,id:randomUUID(),properties:{...page.properties,'訂單類型':{select:{name:'蝦皮'}}}};
      return Response.json({results:[page,closed,shopee],has_more:false});
    },
    getSupabaseInventoryContext:async()=>({organization:{id:org}}),
    supabaseFetch:async (_env,url,options)=>{
      materialReads++;
      assert.equal(options,undefined);
      if(url.includes('/materials?')){assert.ok(url.includes(productId));return [{id:randomUUID(),sku:'CHECK-SKU',notion_page_id:productId}];}
      assert.ok(url.includes('source_order_notion_page_id=eq.'+orderId));
      return [{id:pickId,pick_number:'PK-ISOLATED',status:'已領料',production_quantity:pickQuantity},
        ...(includeArchived?[{id:randomUUID(),status:'已封存',production_quantity:10}]:[])];
    },
    supabaseAll:async (_env,url)=>{
      if(url.includes('/materials?'))return [{notion_page_id:productId,sku:'CHECK-SKU'}];
      if(url.includes('/pick_lists?'))return [{id:pickId,source_order_notion_page_id:orderId,status:'已領料',production_quantity:pickQuantity}];
      assert.ok(url.includes(pickId));return [{pick_list_id:pickId,required_quantity:10,picked_quantity:picked}];
    },
  });
  vm.runInContext(code,context);
  const catalog=await context.workstationOrderPages('<test>');
  assert.equal(catalog[0].id,orderId);
  const linkedOrders=await context.workstationLinkedOrders('<test>',orderId);
  assert.equal(linkedOrders.length,1);
  assert.notEqual(linkedOrders[0].id,orderId);
  const env={WORKSTATION_NOTION_TOKEN:'floor-server-test',PRODUCTION_SCHEDULE_GUARD:{idFromName:name=>name,get:name=>({fetch:async (_url,options)=>{
    if(name.startsWith('erp-order-operation:v1:')){
      const input=JSON.parse(options.body);
      return context.erpWorkstation(new Request(input.url,{method:'POST',headers:input.headers,body:JSON.stringify(input.body)}),env,{},new URL(input.url),true);
    }
    assert.equal(name,'erp-workstation:v1:'+org);
    stored=JSON.parse(options.body);
    if(stored.kind==='access-check'&&!allowFloor)return Response.json({error:'device not authorized'},{status:401});
    if(stored.kind==='list')return Response.json({totals:{},...(stored.includeOrderWork?{orderWork:{[orderId]:{
      plan:{issueBy:'2026-12-07T22:30:00Z',startAt:'2026-12-08T00:10:00Z'},version:2}}}:{})});
    if(startStatusRace&&stored.kind==='event')return Response.json({event:{requestId:stored.command.requestId,eventId:'QA-RACE-START'},batches:[]});
    if(startStatusRace&&stored.kind==='start-source-conflict')return Response.json({receipt:'QA-RACE-START',status:'paused'});
    return Response.json({batches:[]});
  }})}};
  const url=new URL('https://offline.invalid/api/workstation/order?id='+orderId);
  const read=async (role,auth=true)=>context.erpWorkstation(new Request(url,{headers:{
    'X-ERP-Role':role,...(auth?{Authorization:'Bearer fake'}:{}),
  }}),env,{},url);
  assert.equal((await read('warehouse',false)).status,401);
  assert.equal((await read('viewer')).status,403);
  assert.equal(stored,undefined);
  const staffRoute=new URL('https://offline.invalid/api/workstation/events?planning=1');
  const callStaffing=(role,type,id=orderId)=>context.erpWorkstation(new Request(staffRoute,{method:'POST',headers:{
    Authorization:'Bearer fake','X-ERP-Role':role,'Content-Type':'application/json',
  },body:JSON.stringify({type,orderId:id})}),env,{},staffRoute);
  assert.equal((await callStaffing('warehouse','staffing-forecast')).status,403);
  assert.equal((await callStaffing('production','staffing-baseline')).status,403);
  assert.equal((await callStaffing('production','staffing-forecast',randomUUID())).status,404);
  assert.equal((await callStaffing('production','staffing-forecast')).status,200);
  assert.equal(stored.kind,'staffing');
  assert.equal(stored.source.id,orderId);
  assert.equal(materialReads,0);
  sourceReads=0;
  stored=undefined;
  const readSummary=(role,id=orderId,method='GET',authorization='Bearer fake')=>{
    const route=new URL('https://offline.invalid/api/workstation/order-summary?id='+id);
    return context.erpWorkstation(new Request(route,{method,headers:{'X-ERP-Role':role,...(authorization?{Authorization:authorization}:{})}}),env,{},route);
  };
  assert.equal((await readSummary('sales',orderId,'GET',null)).status,401);
  assert.equal((await readSummary('qc')).status,403);
  assert.equal((await readSummary('manager',orderId,'GET','Workstation '+'1'.repeat(40))).status,403);
  assert.equal((await readSummary('manager',orderId,'POST')).status,404);
  assert.equal((await readSummary('viewer','SFG-ISOLATED')).status,400);
  assert.equal((await readSummary('viewer',randomUUID())).status,404);
  page.properties['狀態'].select.name='已完成';
  assert.equal((await readSummary('sales')).status,200);
  assert.equal(stored.kind,'order-summary');
  assert.deepEqual(stored.source,{id:orderId,erpStatus:'已完成'});
  assert.equal(materialReads,0);
  page.properties['狀態'].select.name='生產中';
  page.properties['訂單類型'].select.name='蝦皮';
  assert.equal((await readSummary('viewer')).status,404);
  page.properties['訂單類型'].select.name='半成品';
  const overdueRoute=new URL('https://offline.invalid/api/workstation/order-overdue');
  const readOverdue=(role,authorization='Bearer fake')=>context.erpWorkstation(new Request(overdueRoute,{headers:{
    'X-ERP-Role':role,...(authorization?{Authorization:authorization}:{}),
  }}),env,{},overdueRoute);
  assert.equal((await readOverdue('sales',null)).status,401);
  assert.equal((await readOverdue('qc')).status,403);
  assert.equal((await readOverdue('sales')).status,200);
  assert.equal(stored.kind,'order-overdue');
  assert.deepEqual(stored.ids,[orderId]);
  const planningRoute=new URL('https://offline.invalid/api/workstation/orders?planning=1');
  const embedded=await context.erpWorkstation(new Request(planningRoute,{headers:{
    Authorization:'Bearer fake','X-ERP-Role':'manager',
  }}),env,{},planningRoute);
  assert.equal(embedded.status,200);
  assert.equal(stored.erpPlanning,true);
  assert.equal((await embedded.json()).orders[0].issueState,'pending');
  const productionAccess=new URL('https://offline.invalid/api/workstation/access?view=floor');
  assert.deepEqual(await (await context.erpWorkstation(new Request(productionAccess,{headers:{
    Authorization:'Bearer fake','X-ERP-Role':'production',
  }}),env,{},productionAccess)).json(),{signedIn:true});
  const qcUrl=new URL('https://offline.invalid/api/workstation/qc-board');
  const qcRead=role=>context.erpWorkstation(new Request(qcUrl,{headers:{Authorization:'Bearer fake','X-ERP-Role':role}}),env,{},qcUrl);
  assert.equal((await qcRead('production')).status,403);
  assert.equal((await qcRead('qc')).status,200);
  assert.equal(stored.kind,'qc-board');
  assert.equal((await read('warehouse')).status,200);
  assert.equal(stored.source.writable,false);
  picked=10;
  pickQuantity=8;
  assert.equal((await read('purchase')).status,200);
  assert.equal(stored.source.writable,false);
  assert.match(stored.source.block,/領料單生產件數 8 件，原單 10 件/);
  pickQuantity=10;
  includeArchived=true;
  assert.equal((await read('purchase')).status,200);
  assert.equal(stored.source.writable,true);
  assert.equal(stored.source.pickingId,pickId);
  const floorFetch=(route=url)=>context.erpWorkstation(new Request(route,{headers:{
    Authorization:'Workstation '+('1'.repeat(40)),'X-ERP-Role':'vic',
  }}),env,{},route);
  const before=sourceReads;
  assert.equal((await floorFetch()).status,401);
  assert.equal(sourceReads,before);
  assert.equal(stored.actorRole,'floor');
  assert.match(stored.digest,/^[0-9a-f]{64}$/);
  allowFloor=true;
  startStatusRace=true;
  picked=10;
  page.properties['狀態'].select.name='待排程';
  const raceUrl=new URL('https://offline.invalid/api/workstation/events?view=floor');
  const race=await context.erpWorkstation(new Request(raceUrl,{method:'POST',headers:{
    Authorization:'Bearer fixture','X-ERP-Role':'production','Content-Type':'application/json',
  },body:JSON.stringify({orderId,requestId:randomUUID(),type:'start'})}),env,{},raceUrl);
  assert.equal(race.status,409);
  assert.deepEqual((await race.json()).startConflict,{receipt:'QA-RACE-START',status:'paused'});
  assert.equal(stored.kind,'start-source-conflict');
  startStatusRace=false;
  const floorOrders=new URL('https://offline.invalid/api/workstation/orders');
  page.properties['狀態'].select.name='待排程';
  const newWork=await (await floorFetch(floorOrders)).json();
  assert.equal(newWork.orders[0].id,orderId);
  assert.equal(newWork.orders[0].progress,null);
  assert.equal(newWork.orders[0].floorPlan,undefined);
  const planningUrl=new URL(floorOrders+'?planning=1');
  const fetchPlanning=role=>context.erpWorkstation(new Request(planningUrl,{headers:{
    Authorization:'Bearer fake','X-ERP-Role':role,
  }}),env,{},planningUrl);
  assert.equal((await fetchPlanning('viewer')).status,403);
  const planned=(await (await fetchPlanning('manager')).json()).orders[0];
  assert.equal(planned.floorPlan.startAt,'2026-12-08T00:10:00Z');
  assert.equal(planned.orderWork,undefined);
  for(const status of ['待排程','生產中','待檢驗','待出貨']){
    page.properties['狀態'].select.name=status;
    const response=await floorFetch();
    assert.equal(response.status,200);
    assert.deepEqual((await response.json()).batches,[]);
  }
  for(const status of ['已完成','取消']){
    page.properties['狀態'].select.name=status;
    assert.equal((await floorFetch()).status,404);
    assert.deepEqual((await (await floorFetch(floorOrders)).json()).orders,[]);
  }
  page.properties['狀態'].select.name='生產中';
  assert.equal((await floorFetch(new URL('https://offline.invalid/api/workstation/order?id='+randomUUID()))).status,404);
  const adminURL=new URL('https://offline.invalid/api/workstation/access-codes');
  assert.equal((await context.erpWorkstation(new Request(adminURL,{headers:{
    Authorization:'Workstation '+('1'.repeat(40)),'X-ERP-Role':'manager',
  }}),env,{},adminURL)).status,403);
  const activateURL=new URL('https://offline.invalid/api/workstation/activate');
  const activate=authorization=>context.erpWorkstation(new Request(activateURL,{
    method:'POST',headers:{Authorization:authorization,'Content-Type':'application/json','X-ERP-Role':'vic'},
    body:JSON.stringify({deviceToken:'2'.repeat(40)}),
  }),env,{},activateURL);
  assert.equal((await activate('Bearer fake')).status,401);
  assert.equal((await activate('Workstation-Invite '+'1'.repeat(40))).status,200);
  assert.equal(stored.kind,'access-activate');
  assert.equal(stored.actorRole,'floor-invite');
  assert.match(stored.inviteDigest,/^[0-9a-f]{64}$/);
  assert.match(stored.deviceDigest,/^[0-9a-f]{64}$/);
  assert.notEqual(stored.inviteDigest,stored.deviceDigest);
  page.properties['料件編號']={rich_text:[{plain_text:'S-SELLABLE'}]};
  for(const [type,kind] of [['國外','overseas'],['國內','domestic']]){
    page.properties['訂單類型'].select.name=type;
    const reads=materialReads;
    const details=await (await floorFetch()).json();
    assert.equal(details.source.kind,kind);
    assert.equal(details.source.writable,false);
    assert.deepEqual(details.batches,[]);
    assert.equal((await (await floorFetch(floorOrders)).json()).orders[0].kind,kind);
    const eventURL=new URL('https://offline.invalid/api/workstation/events');
    const response=await context.erpWorkstation(new Request(eventURL,{method:'POST',headers:{
      Authorization:'Bearer fake','X-ERP-Role':'production','Content-Type':'application/json',
    },body:JSON.stringify({orderId,type:'start'})}),env,{},eventURL);
    assert.equal(response.status,403);
    assert.equal(materialReads,reads);
    const embeddedEvent=new URL(eventURL);embeddedEvent.searchParams.set('planning','1');
    const sendPlan=endpoint=>context.erpWorkstation(new Request(endpoint,{method:'POST',headers:{
      Authorization:'Bearer fake','X-ERP-Role':'production','Content-Type':'application/json',
    },body:JSON.stringify({orderId,type:'daily-plan'})}),env,{},endpoint);
    assert.equal((await sendPlan(embeddedEvent)).status,200);
    assert.equal(stored.erpPlanning,true);
    assert.equal(stored.source.customerProduction,true);
    assert.equal(stored.source.pickingId,null);
    embeddedEvent.searchParams.set('view','floor');
    assert.equal((await sendPlan(embeddedEvent)).status,403);
    assert.equal(materialReads,reads+2);
  }
  page.properties['訂單類型'].select.name='蝦皮';
  assert.equal((await floorFetch()).status,404);
  assert.deepEqual((await (await floorFetch(floorOrders)).json()).orders,[]);
  page.properties['訂單類型'].select.name='';
  page.properties['訂單號'].title[0].plain_text='LEGACY-SHOPEE';
  assert.deepEqual((await (await floorFetch(floorOrders)).json()).orders,[]);
});

test('workstation schedules before issue, rejects competing demand and keeps one plan through retry or change',async t=>{
  const now=Date.parse('2026-12-07T10:00:00+08:00');
  t.mock.method(Date,'now',()=>now);
  const {source,send,run,db}=await fixture();
  const material=randomUUID();
  const planning={items:[{id:material,sku:'LIMITED',need:60000,stock:100000}],releasedClaims:[]};
  const first={...source,kind:'domestic',erpStatus:'待排程',writable:false,planning};
  const second={...first,id:randomUUID()};
  const plan=(extra={})=>({type:'plan-order',requestId:randomUUID(),expectedVersion:0,
    startAt:'2026-12-08T09:30:00+08:00',issueBy:'2026-12-08T09:00:00+08:00',...extra});
  const submit=(source,command,actorRole='production')=>({kind:'order-work-event',source,actorRole,command});
  await send(submit(first,plan(),'warehouse'),403);
  await send(submit(first,plan({issueBy:'2026-12-09T09:00:00+08:00'})),400);
  const a=plan(),b=plan();
  const results=await Promise.all([run(submit(first,a)),run(submit(second,b))]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  const [saved,rejected,receipt]=results[0].status===200?[first,second,a]:[second,first,b];
  assert.equal((await send(submit(saved,receipt))).duplicate,true);
  await send(submit(saved,{...receipt,issueBy:'2026-12-08T08:00:00+08:00'}),409);
  const shift=plan({expectedVersion:1,issueBy:'2026-12-08T08:30:00+08:00'});
  const updated=await send(submit(saved,shift));
  assert.equal(updated.orderWork.version,2);
  assert.equal(updated.orderWork.plan.issueBy,'2026-12-08T00:30:00.000Z');
  assert.equal(db.prepare('SELECT count(*) n FROM floor_order_work').get().n,1);
  const board=await send({kind:'list',ids:[saved.id,rejected.id],includeOrderWork:true});
  assert.equal(board.orderWork[saved.id].plan.issueBy,updated.orderWork.plan.issueBy);
  assert.equal(board.orderWork[rejected.id],undefined);
  const planList=await send({kind:'list',ids:[...Array.from({length:81},()=>randomUUID()),saved.id],erpPlanning:true,includeOrderWork:true});
  assert.deepEqual(Object.keys(planList.orderWork),[saved.id]);
  assert.deepEqual(Object.keys(planList.orderWork[saved.id].plan).sort(),['issueBy','startAt']);
  const staleProof={...rejected,planning:{...planning,releasedClaims:[[saved.id,1]]}};
  await send(submit(staleProof,plan()),409);
  const proven={...rejected,planning:{...planning,releasedClaims:[[saved.id,2]]}};
  assert.ok((await send(submit(proven,plan()))).orderWork.plan);
  const cancel={type:'clear-order-plan',requestId:randomUUID(),expectedVersion:2};
  assert.equal((await send(submit(saved,cancel))).orderWork.plan,null);
  assert.equal((await send(submit(saved,cancel))).duplicate,true);
  const afterClear=await send({kind:'list',ids:[saved.id],erpPlanning:true,includeOrderWork:true});
  assert.equal(afterClear.orderWork[saved.id].plan,null);
  assert.equal(db.prepare('SELECT count(*) n FROM floor_batches').get().n,0);
});

test('customer progress is order-level, prevents double entry when assembly is linked and guards new unissued orders',async ()=>{
  const {source,send,db}=await fixture();
  const customer={...source,kind:'overseas',erpStatus:'生產中',writable:false};
  const submit=(original,command)=>send({kind:'order-work-event',source:original,command,actorRole:'production'});
  const report={type:'record-order-progress',requestId:randomUUID(),expectedVersion:0,completedQuantity:4,workNote:'整備完成'};
  for(const original of [{...customer,linkedAssembly:[{id:randomUUID()}]},{...customer,erpStatus:'待排程'},
    {...customer,kind:'assembly'},{...customer,erpStatus:'待出貨'}]){
    await send({kind:'order-work-event',source:original,command:report,actorRole:'production'},409);
  }
  assert.equal((await submit(customer,report)).orderWork.progress.quantity,4);
  assert.equal((await submit(customer,report)).duplicate,true);
  await send({kind:'order-work-event',source:customer,actorRole:'production',
    command:{...report,requestId:randomUUID(),expectedVersion:1,completedQuantity:11}},400);
  await send({kind:'order-work-event',source:customer,actorRole:'production',
    command:{...report,requestId:randomUUID(),expectedVersion:1,completedQuantity:2,workNote:''}},400);
  assert.equal((await submit(customer,{...report,requestId:randomUUID(),expectedVersion:1,completedQuantity:2})).orderWork.progress.quantity,2);
  assert.equal(db.prepare('SELECT count(*) n FROM floor_events').get().n,0);
});

test('shared ERP work and standalone order progress retain one reporting owner',async t=>{
  const now=Date.parse('2026-12-07T10:00:00+08:00');
  t.mock.method(Date,'now',()=>now);
  const {source,send}=await fixture();
  const order={...source,erpStatus:'生產中',kind:'domestic',customerProduction:true};
  const standalone={...order,customerProduction:false};
  const entry=()=>({type:'record-order-progress',requestId:randomUUID(),expectedVersion:0,completedQuantity:3});
  const target=()=>({type:'daily-plan',requestId:randomUUID(),workUnitId:randomUUID(),day:'2026-12-07',
    target:5,materialsReady:true,planVersion:0});
  await send({kind:'event',erpPlanning:true,source:order,command:target(),actorRole:'production'});
  await send({kind:'order-work-event',includeOrderWork:true,source:standalone,command:entry(),actorRole:'production'},409);
  assert.equal((await send({kind:'read',includeOrderWork:true,source:standalone})).nativeCustomerWork,true);
  const another={...order,id:randomUUID()};
  await send({kind:'order-work-event',includeOrderWork:true,source:{...another,customerProduction:false},command:entry(),actorRole:'production'});
  await send({kind:'event',erpPlanning:true,source:another,command:target(),actorRole:'production'},409);
  const third={...order,id:randomUUID()};
  const child={...source,kind:'assembly',erpStatus:'生產中',id:randomUUID(),number:'SFG-BOUND'};
  await send({kind:'event',erpPlanning:true,source:third,linkedOrder:child,actorRole:'production',
    command:{type:'link-assembly',requestId:randomUUID(),workUnitId:randomUUID(),assemblyId:child.id}});
  const linked=await send({kind:'read',includeOrderWork:true,source:{...third,customerProduction:false}});
  assert.equal(linked.linkedAssembly.id,child.id);
  const ids=[order.id,another.id,third.id,child.id];
  for(const erpPlanning of [true,false]){
    const list=await send({kind:'list',ids,erpPlanning,includeOrderWork:true,includeToday:true,actorRole:'production'});
    assert.deepEqual(list.todayIds,[order.id,another.id]);
    if(!erpPlanning)assert.equal(list.daily,undefined);
  }
  await send({kind:'order-work-event',includeOrderWork:true,source:{...third,customerProduction:false},command:entry(),actorRole:'production'},409);
});

test('standalone recent production separates Taiwan dates and does not count shift receipts twice',async t=>{
  let stamp=Date.parse('2026-12-07T09:00:00+08:00');
  t.mock.method(Date,'now',()=>stamp);
  const {source,command,send}=await fixture();
  const original={...source,kind:'assembly',erpStatus:'生產中'};
  const unit=randomUUID();
  const sendEvent=(type,version,amount=0,extra={})=>send({kind:'event',source:original,actorRole:'production',
    floorView:true,includeOrderWork:true,command:command(type,unit,version,0,amount,{occurredAt:new Date(stamp).toISOString(),...extra})});
  const started=await sendEvent('start',0,0,{requestId:unit});
  assert.equal(started.productionDays.days[0].quantity,0);
  stamp=Date.parse('2026-12-07T09:30:00+08:00');
  await sendEvent('report',2,3);
  stamp=Date.parse('2026-12-07T11:00:00+08:00');
  const checkpoint=await sendEvent('checkpoint',3,0,{day:'2026-12-07',slot:'am',reportStatus:'working'});
  assert.equal(checkpoint.productionDays.days[0].quantity,3);
  assert.deepEqual(checkpoint.productionDays.days[0].checkpoints,{am:1,pm:0});
  stamp=Date.parse('2026-12-07T11:05:00+08:00');
  await sendEvent('pause',3,0,{pauseReason:'materials'});
  stamp=Date.parse('2026-12-08T09:00:00+08:00');
  await sendEvent('resume',4);
  stamp=Date.parse('2026-12-08T09:15:00+08:00');
  const result=await sendEvent('report',5,2);
  const history=result.productionDays.days;
  assert.equal(result.productionDays.source,'batch-work');
  assert.equal(history.length,7);
  assert.equal(history[0].day,'2026-12-08');
  assert.equal(history[0].quantity,2);
  assert.equal(history[0].activeMs,15*60000);
  assert.equal(history[1].day,'2026-12-07');
  assert.equal(history[1].quantity,3);
  assert.deepEqual(history[1].checkpoints,{am:1,pm:0});
  assert.equal(history[2].hasRecords,false);
  assert.equal(result.batches[0].quantity,5);
});

test('ERP and floor list planned starts only on the Taiwan date and never count an empty plan twice',async t=>{
  let clock=Date.parse('2026-12-07T10:00:00+08:00');
  t.mock.method(Date,'now',()=>clock);
  const {source,send}=await fixture();
  const ids=[source.id,source.id],command={type:'plan-order',requestId:randomUUID(),expectedVersion:0,
    startAt:'2026-12-08T01:30:00+08:00',issueBy:'2026-12-08T01:00:00+08:00'};
  await send({kind:'order-work-event',actorRole:'production',source:{...source,kind:'domestic',erpStatus:'待排程',writable:true},command});
  for(const [hour,expected] of [[0,[]],[15,[source.id]],[39,[]]]){
    clock=Date.parse('2026-12-07T10:00:00+08:00')+hour*3600000;
    for(const erpPlanning of [true,false]){
      const response=await send({kind:'list',ids,erpPlanning,includeOrderWork:true,includeToday:true,actorRole:'production'});
      assert.deepEqual(response.todayIds,expected);
    }
  }
});

test('standalone daily customer progress uses changes in cumulative amounts and retains corrections',async t=>{
  let stamp=Date.parse('2026-12-07T09:00:00+08:00');
  t.mock.method(Date,'now',()=>stamp);
  const {source,send}=await fixture();
  const customer={...source,kind:'overseas',erpStatus:'生產中'};
  const report=(version,amount,workNote='')=>send({kind:'order-work-event',includeOrderWork:true,actorRole:'production',source:customer,
    command:{type:'record-order-progress',requestId:randomUUID(),expectedVersion:version,completedQuantity:amount,workNote}});
  await report(0,2);
  await report(1,5);
  stamp=Date.parse('2026-12-08T09:00:00+08:00');
  const result=await report(2,4,'盤點修正');
  assert.equal(result.productionDays.source,'order-progress');
  assert.deepEqual(result.productionDays.days.slice(0,2),[
    {day:'2026-12-08',quantity:-1,target:null,hasRecords:true},{day:'2026-12-07',quantity:5,target:null,hasRecords:true},
  ]);
  assert.equal(result.orderWork.progress.quantity,4);
  const summary=await send({kind:'order-summary',source:customer});
  assert.equal(summary.hasActivity,true);
  assert.equal(summary.daily.quantity,-1);
  assert.equal(summary.total.quantity,4);
  assert.equal(summary.total.activeMs,null);
  assert.equal(result.productionDays.days[2].hasRecords,false);
});

test('standalone checkpoint choices expose prior eligible windows and preserve the original event ledger',async t=>{
  let stamp=Date.parse('2026-12-06T10:00:00+08:00');
  t.mock.method(Date,'now',()=>stamp);
  const {source,command,send}=await fixture();
  const original={...source,kind:'assembly',erpStatus:'生產中'};
  const unit=randomUUID();
  const event=(type,version,amount=0,extra={})=>command(type,unit,version,0,amount,
    {occurredAt:new Date(stamp).toISOString(),...extra});
  const submit=(command,expected=200)=>send({kind:'event',source:original,actorRole:'production',
    floorView:true,includeOrderWork:true,command},expected);
  await submit(event('start',0,0,{requestId:unit}));
  stamp=Date.parse('2026-12-06T10:20:00+08:00');
  await submit(event('report',2,3));
  stamp=Date.parse('2026-12-06T11:00:00+08:00');
  await submit(event('pause',3,0,{pauseReason:'materials'}));
  stamp=Date.parse('2026-12-07T10:00:00+08:00');
  const read=()=>send({kind:'read',source:original,actorRole:'production',includeOrderWork:true});
  const {batches:[batch]}=await read();
  assert.deepEqual(batch.checkpointOptions,[
    {day:'2026-12-07',slots:['am']},
    {day:'2026-12-06',slots:['am','pm']},
  ]);
  const am=event('checkpoint',4,0,{day:'2026-12-06',slot:'am',reportStatus:'paused',workNote:'補登原紀錄'});
  await submit({...am,quantityDelta:1},409);
  const accepted=await submit(am);
  assert.equal(accepted.batches[0].checkpoints[0].day,'2026-12-06');
  assert.equal(accepted.batches[0].checkpoints[0].quantity,3);
  assert.equal(accepted.batches[0].checkpoints[0].addedQuantity,0);
  assert.equal(accepted.batches[0].quantity,3);
  assert.equal(accepted.batches[0].version,4);
  assert.equal((await submit(am)).duplicate,true);
  const fresh=await read();
  assert.ok(!fresh.batches[0].checkpointOptions.some(c=>c.day==='2026-12-06'&&c.slots.includes('am')));
  assert.equal(fresh.batches[0].checkpoints.length,1);
  const embedded=await send({kind:'read',source:original,actorRole:'production'});
  assert.equal(embedded.batches[0].checkpointOptions,undefined);
});
