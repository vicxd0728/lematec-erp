const {test}=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {fixture}=require('./helpers/shipment_batches.cjs');
test('two shipments preserve original quantity and note, only last closes, replay does not write',async()=>{
 const {state,batch,run}=await fixture(),a=batch(),p=state.page.properties;
 const first=await (await run(a)).json();
 assert.equal(first.remaining,1120,JSON.stringify(first));assert.equal(p.狀態.select.name,'待出貨');assert.equal(p.實際出貨日.date,null);
 assert.equal((await run(a)).status,200);assert.equal((await run({...a,qty:1})).status,409);
 assert.equal((await run(batch(1121,800))).status,400);
 assert.equal((await run(batch(1120,800))).status,200);
 assert.equal(p.狀態.select.name,'已完成');assert.equal(p.實際出貨日.date.start,a.day);
 assert.equal((await run(a)).status,200);assert.equal(state.writes,2);
 assert.equal(p.業務備註.rich_text[0].plain_text,'keep');assert.equal(p.訂購數量.number,1920);
});
test('concurrent, stale, wrong original ID or role and pending return cannot add a shipment',async()=>{
 const {state,batch,run}=await fixture();
 for(const b of [{qty:0},{qty:1.2},{qty:1921},{day:'2038-04-22'},{day:'2026-02-30'},{productId:randomUUID()},{orderId:randomUUID()},{total:2000}]){
   assert.ok(!(await run({...batch(),...b})).ok);
 }
 assert.equal((await run(batch(),'viewer')).status,403);
 state.blocked=true;assert.equal((await run(batch())).status,409);state.blocked=false;
 let release;state.pause=new Promise(r=>release=r);
 // Synchronize on the actual paused write, not a CPU-dependent number of event-loop turns.
 const entered=new Promise(resolve=>{state.atWrite=resolve;});
 const a=run(batch());
 await Promise.race([entered,a.then(()=>{throw Error('first shipment never reached write');})]);
 assert.equal(state.checks,2);
 const b=await run(batch());release();assert.equal(b.status,409);assert.ok((await a).ok);
 assert.equal((await run(batch())).status,409);assert.equal(state.writes,1);
});
test('lost receipt reconciles read-only, malformed history and CRM or proxy completion stop',async()=>{
 const {state,batch,run,ctx,id,env}=await fixture(),a=batch();
 state.lost=true;assert.equal((await run(a)).status,409);
 assert.equal((await run(a)).status,200);assert.equal(state.writes,1);
 assert.equal((await ctx.writeCrmShipment({...a,shipDate:a.day},'synthetic',{})).status,409);
 const proxy=body=>ctx.guardedOrderProxy({token:'synthetic',endpoint:'pages/'+id,body},env,{});
 for(const properties of [{狀態:{select:{name:'已完成'}}},{訂購數量:{number:100}},{出貨批次:{rich_text:[]}}]){
   assert.equal((await proxy({properties})).status,409);
 }
 state.page.properties.出貨批次.rich_text=[{plain_text:'malformed'}];
 assert.equal((await run(batch(1,800))).status,409);assert.equal(state.writes,1);
});
test('same number cannot cross order IDs, staged partial prevents a return request, no schema means no changes',async()=>{
 const {state,batch,run,ctx,id,env}=await fixture(),other=await fixture();
 assert.equal((await run(other.batch())).status,409);assert.equal(other.state.writes,0);
 const props=state.page.properties;
 delete props.出貨批次;assert.equal((await run(batch())).status,409);assert.equal(state.writes,0);
 props.出貨批次={rich_text:[]};props.訂單類型.select.name='國外';
 assert.equal((await run(batch())).status,200);
 const pick=randomUUID();
 ctx.supabaseSingle=async()=>({id:pick,status:'已確認扣料',source_order_notion_page_id:id});
 const request=new Request('https://erp.test/api/picking/return-request',{method:'POST',headers:{Authorization:'Bearer synthetic','X-ERP-Role':'sales'},
   body:JSON.stringify({pick_id:pick,notes:'QA'})});
 const result=await ctx.erpPickingReturnRequest(request,env,{});
 assert.equal(result.status,400);assert.match((await result.json()).error,/不可|不能直接回料/);
 assert.equal(state.writes,1);
});
