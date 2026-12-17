const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const {webcrypto,randomUUID}=require('node:crypto');

test('real Worker gate dispatch serializes synthetic start, edit and cancellation and fences unknown results',async()=>{
  const {OrderGate}=await import('../erp-order-gate.mjs');
  let code=fs.readFileSync(require('node:path').join(__dirname,'..','cloudflare-worker-green-wave-c22f-FULL-UPDATED.js'),'utf8')
    .replace(/^import .*\r?\n/gm,'').replace(/^export default /m,'globalThis.worker = ')
    .replace(/^export \{getSupabaseInventoryContext, supabaseAll, erpNoteHistoryPolicy, historyNoteGroup\};/m,'')
    .replace(/^export class ProductionScheduleGuard/m,'class ProductionScheduleGuard');
  const ctx=vm.createContext({OrderGate,Request,Response,Headers,URL,TextEncoder,crypto:webcrypto,console,
    workstationId:/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i});
  vm.runInContext(code+'\nglobalThis.Guard=ProductionScheduleGuard; globalThis.sendGuarded=guardedOrderOperation;',ctx);
  const rows=new Map(),storage={get:async key=>rows.get(key),put:async(key,value)=>rows.set(key,value),delete:async key=>rows.delete(key)};
  let release;const held=new Promise(resolve=>{release=resolve;});let starts=0,cancels=0,edits=0;
  ctx.syntheticStart=async()=>{starts++;await held;return Response.json({event:'QA-START'});};
  ctx.syntheticCancel=async()=>{cancels++;return Response.json({ok:true});};
  ctx.syntheticEdit=async()=>{edits++;return Response.json({object:'page',id:'QA'});};
  let sourceStatus='生產中';ctx.syntheticRead=async()=>({properties:{'狀態':{select:{name:sourceStatus}}}});
  vm.runInContext('erpWorkstation=syntheticStart; erpOrderStockAction=syntheticCancel; guardedOrderProxy=syntheticEdit; corderRecoveryNotion=syntheticRead;',ctx);
  const object=new ctx.Guard({storage},{}),id=randomUUID();
  const binding={idFromName:name=>name,get:name=>({fetch:(url,init)=>object.fetch(new Request(url,init))})};
  const env={PRODUCTION_SCHEDULE_GUARD:binding},headers={'Content-Type':'application/json',Authorization:'Bearer synthetic','X-ERP-Role':'manager'};
  const call=(kind,body)=>ctx.sendGuarded(new Request('https://erp.test/'+kind,{method:'POST',headers}),env,{},id,kind,body);
  const start=call('workstation',{orderId:id,type:'start',requestId:randomUUID()});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal((await call('stock',{order_id:id,action:'cancel'})).status,409);
  assert.equal((await call('proxy',{erp_operation_id:randomUUID()})).status,409);
  release();assert.equal((await start).status,200);assert.equal(starts,1);assert.equal(cancels,0);assert.equal(edits,0);
  const op=randomUUID(),edit={erp_operation_id:op,endpoint:'pages/'+id,body:{properties:{'狀態':{select:{name:'生產中'}}}}};
  assert.equal((await call('proxy',edit)).status,200);assert.equal((await call('proxy',edit)).status,200);assert.equal(edits,1);
  sourceStatus='取消';assert.equal((await call('proxy',edit)).status,409);assert.equal(edits,1);
  ctx.syntheticCancel=async()=>{cancels++;if(cancels===1)throw Error('lost after send');return Response.json({ok:true});};
  vm.runInContext('erpOrderStockAction=syntheticCancel;',ctx);
  const lost=await call('stock',{order_id:id,action:'cancel'});assert.equal(lost.status,409);
  const retry=await call('stock',{order_id:id,action:'cancel'});assert.equal(retry.status,200);assert.equal(cancels,2);
  const replay=await call('stock',{order_id:id,action:'cancel'});assert.equal(replay.status,200);assert.equal(cancels,2);
  assert.equal((await call('workstation',{orderId:id,type:'start',requestId:randomUUID()})).status,409);
});

test('terminal fence stops a late start even after lost cancellation is retried',async()=>{
  const {OrderGate}=await import('../erp-order-gate.mjs');const rows=new Map();
  const storage={get:async k=>rows.get(k),put:async(k,v)=>rows.set(k,v),delete:async k=>rows.delete(k)};
  const gate=new OrderGate(storage);let cancelCalls=0,startCalls=0;
  const cancel={key:'QA-CANCEL',signature:'QA',execute:async()=>{cancelCalls++;throw Error('lost');}};
  assert.equal((await gate.run(cancel)).state,'pending');
  assert.equal((await gate.run({...cancel,reconcile:async()=>{cancelCalls++;return {state:'confirmed',proof:'safe-terminal-fence',value:{status:200,body:'{}'}};}})).state,'confirmed');
  assert.equal((await gate.run({key:'QA-START',signature:'START',execute:async()=>{startCalls++;}})).state,'closed');
  assert.equal((await gate.run(cancel)).replayed,true);
  assert.equal(cancelCalls,2);assert.equal(startCalls,0);
});

test('Notion trash action uses exact original order and existing cancellation guard',async()=>{
  let code=fs.readFileSync(require('node:path').join(__dirname,'..','cloudflare-worker-green-wave-c22f-FULL-UPDATED.js'),'utf8')
    .replace(/^import .*\r?\n/gm,'').replace(/^export default /m,'globalThis.worker = ')
    .replace(/^export \{getSupabaseInventoryContext, supabaseAll, erpNoteHistoryPolicy, historyNoteGroup\};/m,'')
    .replace(/^export class ProductionScheduleGuard/m,'class ProductionScheduleGuard');
  const id=randomUUID(),db=randomUUID();let action;
  const ctx=vm.createContext({Request,Response,Headers,URL,TextEncoder,crypto:webcrypto,console,
    workstationId:/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i});
  vm.runInContext(code,ctx);
  ctx.fixturePage=async()=>({id,parent:{database_id:db},properties:{'狀態':{select:{name:'待排程'}}}});
  ctx.fixtureScope=async()=>({signature:'QA-PROOF'});
  ctx.fixtureAction=async(req,_env,_cors,guarded)=>{action={body:await req.json(),guarded};return Response.json({ok:true});};
  ctx.fixtureDb=db;
  vm.runInContext("corderRecoveryNotion=fixturePage;orderStockScope=fixtureScope;erpOrderStockAction=fixtureAction;BOARD_DB.orders=fixtureDb;",ctx);
  const result=await ctx.guardedOrderProxy({token:'synthetic',role:'manager',endpoint:'pages/'+id.replaceAll('-',''),body:{in_trash:true}}, {},{});
  assert.equal(result.status,200);assert.equal(action.guarded,true);assert.equal(action.body.order_id,id);assert.equal(action.body.action,'archive');
});

test('Worker routes a compact order ID through the gate, and requires a retry ID',async()=>{
  const {OrderGate}=await import('../erp-order-gate.mjs');
  const code=fs.readFileSync(require('node:path').join(__dirname,'..','cloudflare-worker-green-wave-c22f-FULL-UPDATED.js'),'utf8')
    .replace(/^import .*\r?\n/gm,'').replace(/^export default /m,'globalThis.worker = ')
    .replace(/^export \{getSupabaseInventoryContext, supabaseAll, erpNoteHistoryPolicy, historyNoteGroup\};/m,'')
    .replace(/^export class ProductionScheduleGuard/m,'class ProductionScheduleGuard');
  const id=randomUUID(),db=randomUUID();let writes=0,trashed=false;
  const ctx=vm.createContext({OrderGate,Request,Response,Headers,URL,TextEncoder,crypto:webcrypto,console,
    workstationId:/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i});
  vm.runInContext(code+'\nglobalThis.Guard=ProductionScheduleGuard;',ctx);
  ctx.fakePage=async()=>({id,parent:{database_id:db},archived:trashed});ctx.fakeRole=async()=>null;ctx.fakeHistory=async()=>true;
  ctx.fakeProxy=async()=>{writes++;trashed=true;return Response.json({object:'page',id});};ctx.fakeDb=db;
  vm.runInContext('corderRecoveryNotion=fakePage;enforceErpRouteRole=fakeRole;erpNoteHistoryProxyAllowed=fakeHistory;guardedOrderProxy=fakeProxy;BOARD_DB.orders=fakeDb;',ctx);
  const maps=new Map(),objects=new Map();const env={PRODUCTION_SCHEDULE_GUARD:{idFromName:name=>name,get:name=>{
    if(!objects.has(name)){const rows=new Map();maps.set(name,rows);const storage={get:async k=>rows.get(k),put:async(k,v)=>rows.set(k,v),delete:async k=>rows.delete(k)};objects.set(name,new ctx.Guard({storage},env));}
    return {fetch:(url,init)=>objects.get(name).fetch(new Request(url,init))};
  }}};
  const body={token:'synthetic',role:'manager',method:'PATCH',endpoint:'pages/'+id.replaceAll('-',''),body:{in_trash:true}};
  const submit=payload=>ctx.worker.fetch(new Request('https://erp.test/',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}),env);
  assert.equal((await submit(body)).status,409);assert.equal(writes,0);
  const withId={...body,erp_operation_id:randomUUID()};assert.equal((await submit(withId)).status,200);
  assert.equal((await submit(withId)).status,200);assert.equal(writes,1);
  assert.equal([...objects.keys()][0],'erp-order-operation:v1:'+id.replaceAll('-',''));
});
