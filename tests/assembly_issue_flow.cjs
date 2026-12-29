const assert=require('node:assert/strict'),{randomUUID:id}=require('node:crypto');
async function setup(){
 const p=await require('./assembly_issue_pg.cjs')(),f=await require('./instructions.cjs')();
 const {db,q,parent,a,b,org,wh}=p,{source,call,env}=f;
 env.SUPABASE_ORGANIZATION_ID=org;env.SUPABASE_WAREHOUSE_ID=wh;
 source.erpStatus='待領料';
 const read=global.fetch,so1=id(),so2=id(),oid=source.id;
 const page=async()=>{const o=await (await read('https://api.notion.com/v1/pages/'+oid)).json();
  o.properties.訂單類型={select:{name:'半成品'}};return o;};
 const sale=async (n,k)=>{const s=await page();s.id=k;s.properties.訂單類型.select.name='國內';
  s.properties.訂單號.title[0].plain_text='QA-SO-'+n;s.properties.狀態.select.name='待領料';s.properties.訂購數量.number=60;return s;};
 await db.exec("update materials set notion_page_id='"+source.productId+"',sku='QA-FLT' where id='"+parent+"';update materials set sku='QA-A' where id='"+a+"';update materials set sku='QA-B' where id='"+b+"'");
 f.testFill=()=>db.exec("update inventory_balances set quantity=.85 where material_id='"+b+"'");
 const statuses=[];
 global.fetch=async(url,opt={})=>{
  const u=new URL(url),path=u.pathname,t=path.split('/').at(-1);
  if(path==='/rest/v1/erp_supply_jobs'&&(opt.method||'GET')==='GET'&&u.searchParams.get('organization_id')==='eq.'+org)return Response.json([]);
  if(path.endsWith('/query')&&path.includes('50b7ce68'))return Response.json({results:[await page(),await sale(1,so1),await sale(2,so2)],has_more:false});
  if(path==='/v1/pages/'+oid){
   if(opt.method==='PATCH'){source.erpStatus=JSON.parse(opt.body).properties.狀態.select.name;statuses.push(source.erpStatus);}
   return Response.json(await page());
  }
  if(t==='erp_assembly_issue_v608'){
    const args=JSON.parse(opt.body);
    try{return Response.json((await db.query('select erp_assembly_issue_v608($1,$2,$3,$4,$5,$6,$7,$8,$9) as r',[...Object.values(args).slice(0,8),JSON.stringify(args.p_lines)])).rows[0].r);}
    catch(e){return Response.json({message:e.message},{status:400});}
  }
  if(['materials','pick_lists','pick_items','inventory_balances','inventory_transactions','bom_headers','bom_items'].includes(t)){
   let rows=await q('select * from '+t);
   if(t==='inventory_transactions')for(const tx of rows)tx.materials=(await q('select * from materials')).find(m=>m.id===tx.material_id);
   for(const [k,v] of u.searchParams){
     if(v.startsWith('eq.'))rows=rows.filter(r=>r[k]===v.slice(3));
     if(v==='is.null')rows=rows.filter(r=>r[k]==null);
   }
   return Response.json(rows);
  }
  return read(url,opt);
 };
 const alloc='/api/workstation/allocations',route='/api/orders/stock-action',ev='/api/workstation/events?view=floor',planning='/api/workstation/events?planning=1';
 const view=()=>call('/api/orders/stock-audit?components=1&order_id='+oid,'warehouse');
 const body=r=>({action:'issue_components',order_id:oid,requestId:id(),parentId:r.parentId,planned:100,productId:source.productId,
  lines:r.components.map(({id,need,was,take})=>({id,need,was,take}))});
 const mark=()=>call(planning,'warehouse',{type:'mark-issued',orderId:oid});
 const unit=id(),act=(type,version,extra={})=>({type,orderId:oid,workUnitId:unit,requestId:id(),expectedVersion:version,quantityDelta:0,occurredAt:new Date().toISOString(),...extra});
 const start=()=>call(ev,'production',act('start',0,{requestId:unit,productionLine:'line1',crewSize:3}));
 const restock=()=>db.exec("update inventory_balances set quantity=.34 where material_id='"+b+"'");
 return {f,so1,so2,oid,source,alloc,route,ev,planning,view,body,mark,act,start,restock,call,statuses,q,close:async()=>{await db.close();f.close();}};
}
module.exports=setup;
if(require.main===module)(async()=>{
 for(const full of [true,false]){
 const {f,so1,so2,oid,source,alloc,route,ev,view,body,mark,act,start,restock,call,statuses,q,close}=await setup();
 const line={orderId:oid,requestId:id(),revision:0,productId:source.productId,planned:100,lines:[{id:so1,qty:40},{id:so2,qty:50}]};
 await call(alloc,'viewer',line,403);
 await call(alloc,'manager',{...line,lines:[{id:so1,qty:60},{id:so2,qty:50}]},409);
 await call(alloc,'manager',{...line,lines:[line.lines[0],line.lines[0]]},409);
 assert.equal((await call(alloc,'manager',line)).allocation.surplus,10);
 assert.ok((await call(alloc,'manager',line)).duplicate);
 await call(alloc,'manager',{...line,requestId:id()},409);
 assert.equal((await call(alloc)).allocations.length,1);

 const count=async()=>+(await q('select count(*) n from inventory_transactions'))[0].n;
 const first=body(await view());
 if(full){await f.testFill();first.lines[1].take=.85;}
 const reply=await call(route,'warehouse',first);
 assert.equal(reply.partial,!full);
 const replay=await call(route,'warehouse',first);assert.deepEqual(replay.transactions,reply.transactions);
 await call(route,'warehouse',{...first,requestId:id()},409);
 assert.equal(await count(),2);
 assert.equal((await mark()).erpStatus,'待排程');
 const board=await call('/api/workstation/orders?planning=1','production');
 const wo=board.orders.find(r=>r.id===oid);assert.equal(wo.issueState,full?'issued':'partial');
 assert.equal(wo.supply.length,2);
 const started=await start();assert.equal(source.erpStatus,'生產中');assert.equal(started.batches[0].status,'running');
 let version=2;
 if(!full){
  const mes=(await call('/api/workstation/mes','manager')).orders.find(o=>o.id===oid);
  assert.equal(mes.capacity,60);assert.ok(mes.short);
  await call(ev,'manager',act('handoff',version),409);
  await call(ev,'production',act('report',version,{quantityDelta:61}),409);
  const entry=act('report',version++,{quantityDelta:60});
  await call(ev,'production',entry);assert.ok((await call(ev,'production',entry)).duplicate);
  await restock();
  const next=await view();assert.equal(next.state,'partial');assert.equal(next.components[1].take,.34);
  const supplement=body(next);
  assert.equal((await call(route,'warehouse',supplement)).partial,false);
  await call(route,'warehouse',supplement);
  assert.equal(await count(),3);
  assert.equal((await mark()).erpStatus,'生產中');
 }
 await call(ev,'production',act('report',version++,{quantityDelta:full?100:40}));
 const finish=await call(ev,'production',act('finish',version++));
 const transfer=act('handoff',version++,{finishEventId:finish.event.eventId,reason:'QA'});
 assert.equal((await call(ev,'manager',transfer)).transferState,'sent');
 await call(ev,'manager',transfer);
 assert.deepEqual(statuses,['待排程','生產中','待檢驗']);
 assert.equal(await count(),full?2:3);
 console.log('PASS',full?'full':'partial + supplement',statuses);
 await close();
 }
})().catch(e=>{console.error(e.stack);process.exitCode=1});
