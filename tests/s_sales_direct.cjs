const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const {randomUUID:id}=require('node:crypto');
const src=fs.readFileSync(__dirname+'/../cloudflare-worker-green-wave-c22f-FULL-UPDATED.js','utf8');
const section=(a,b)=>src.slice(src.indexOf(a),src.indexOf(b,src.indexOf(a)));
async function directFixture(type='國內',sku='S-KIT'){
 const {OrderGate}=await import('../erp-order-gate.mjs');
 const {workstationId,workstationRoles,orderProgressRoles,floorActions,orderWorkActions}=await import('../erp-workstation-core.mjs');
 const org=id(),db=id(),warehouse=id(),order=id(),product=id(),material=id(),pid=id();
 const props={'訂單號':{title:[{plain_text:'QA-S-01'}]},'訂單類型':{select:{name:type}},'訂購數量':{number:3},'成品':{relation:[{id:product}]},'狀態':{select:{name:'待領料'}}};
 const page={object:'page',id:order,properties:props,parent:{database_id:db}};
 const pick={id:pid,pick_number:'QA-1',status:'已領料',production_quantity:3,source_payload:{deduction_rule:'s_sales_bom_v1',parent_material_id:material,order_quantity:3}};
 const items=[6,3].map(q=>({material_id:id(),required_quantity:q,picked_quantity:q}));
 const receipts=items.map(i=>({...i,id:id(),source_number:pick.pick_number,warehouse_id:warehouse,source_type:'order_pick_batch',quantity_delta:-i.picked_quantity}));
 const patches=[],state={drop:false},storage=new Map();
 const read=async(e,path,opts)=>{
   if(opts)throw Error('unexpected write');
   if(path.includes('/materials?')&&path.includes(product))return [{id:material,sku,notion_page_id:product}];
   if(path.includes('/pick_lists?')&&path.includes(order))return [pick];
   if(path.includes('/pick_items?')&&path.includes(pid))return items;
   if(path.includes('/inventory_transactions?'))return path.includes(order)?receipts:[];
   throw Error('unexpected path '+path);
 };
 const ctx=vm.createContext({Request,Response,URL,AbortSignal,OrderGate,workstationId,workstationRoles,orderProgressRoles,floorActions,orderWorkActions,
   crypto,TextEncoder,Uint8Array,BOARD_DB:{orders:db},canonicalNotionId:v=>String(v||'').replace(/-/g,''),
   sha256Short:async v=>require('crypto').createHash('sha256').update(v).digest('hex'),
   cleanText:v=>String(v||'').trim(),cleanSku:v=>String(v||'').trim(),propDate:()=>'',propSelect:(p,k)=>p[k]?.select?.name||'',
   erpClientAuthorized:async()=>true,erpBearerToken:()=>'<synthetic>',supabaseFetch:read,supabaseAll:read,
   getSupabaseInventoryContext:async()=>({organization:{id:org},warehouse:{id:warehouse}}),
   corderRecoveryNotion:async(_,key,patch)=>{
     assert.equal(key,order);
     if(patch){patches.push(patch);Object.assign(props,patch);if(state.drop)throw Error('lost response');}
     return structuredClone(page);
   }});
 const gate=section('  async orderOperation(request){','const BOARD_DB =');
 vm.runInContext('class Guard {\n'+gate+'\nthis.g=new Guard();\n'+section('const workstationFloorStatus=','async function erpBoardSummary(')+section('async function validateOrderPickBatch','function pickingDateTime'),ctx);
 const env={PRODUCTION_SCHEDULE_GUARD:{idFromName:v=>v,get:()=>({fetch:(url,opts)=>ctx.g.orderOperation(new Request(url,opts))})}};
 ctx.g.env=env;ctx.g.storage={get:k=>storage.get(k),put:(k,v)=>storage.set(k,v),delete:k=>storage.delete(k)};
 const send=async(role='warehouse',action='mark-issued')=>{
  const url=new URL('https://offline.invalid/api/workstation/events?planning=1');
  const resp=await ctx.erpWorkstation(new Request(url,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer synthetic','X-ERP-Role':role},body:JSON.stringify({type:action,orderId:order})}),env,{},url);
  return {status:resp.status,...await resp.json()};
 };
 return {send,props,receipts,pick,items,patches,state,storage};
}
for(const t of ['國內','國外','domestic','overseas'])test(t+' S- original pick proof goes to shipping only once',async()=>{
 const x=await directFixture(t);
 const r=await x.send();assert.equal(r.erpStatus,'待出貨',JSON.stringify(r));
 assert.equal((await x.send()).erpStatus,'待出貨');
 assert.equal(x.patches.length,1);
});
test('S- partial, wrong parent, missing receipt, reversal, wrong warehouse, wrong quantity and unauthorized roles stop before status writes',async()=>{
 for(const mutate of [x=>x.items[0].picked_quantity--,x=>x.pick.source_payload.parent_material_id=id(),x=>x.receipts.pop(),
   x=>x.receipts[0].source_type='order_identity_reversal',x=>x.receipts[0].warehouse_id=id(),x=>x.receipts[1].quantity_delta--,x=>x.props['狀態'].select.name='取消']){
   const x=await directFixture();mutate(x);assert.notEqual((await x.send()).status,200);assert.equal(x.patches.length,0);
 }
 const previous=await directFixture();previous.props['狀態'].select.name='待排程';
 assert.equal((await previous.send('purchase')).erpStatus,'待出貨');assert.equal(previous.patches.length,1);
 const x=await directFixture();assert.equal((await x.send('sales')).status,403);
 assert.equal((await x.send('production','mark-production')).status,409);assert.equal(x.patches.length,0);
});
test('lost S- receipt clears the gate by readback, simultaneous request cannot issue twice',async()=>{
 const x=await directFixture();x.state.drop=true;
 assert.equal((await x.send()).status,409);assert(x.storage.has('pending'));
 assert.equal((await x.send()).erpStatus,'待出貨');assert.equal(x.patches.length,1);assert(!x.storage.has('pending'));
 const y=await directFixture();await Promise.all([y.send(),y.send()]);assert.equal(y.patches.length,1);
});
test('non S sales and assembly still wait for scheduling, replenishment excluded',async()=>{
 for(const [type,sku] of [['國內','A'],['半成品','S-A']]){
   const x=await directFixture(type,sku);assert.equal((await x.send()).erpStatus,'待排程');
 }
 const x=await directFixture('蝦皮');assert.notEqual((await x.send()).status,200);assert.equal(x.patches.length,0);
});
