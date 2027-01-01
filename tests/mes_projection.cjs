const fixture=require('./instructions.cjs'),assert=require('node:assert/strict'),{randomUUID:id}=require('node:crypto');
async function scenario({unstarted=false}={}){
 const f=await fixture(),{source,state,call}=f;
 const customer=id(),other=id(),unit=id(),read=global.fetch;
 state.issued=true;source.erpStatus='生產中';
 const flags={stale:false,broken:false,short:false};
 global.fetch=async(url,opt={})=>{
   const u=new URL(url);
   if(u.pathname==='/rest/v1/erp_supply_jobs'){
     assert.equal(opt.method||'GET','GET');
     return Response.json([{id:unit,related_order:source.id,material_sku:'QA-X',status:'加工中',steps:[{type:'沖壓',supplier:'PRIVATE'}],current_step:0,work_number:'SC-QA',events:[]}]);
   }
   if(u.pathname.endsWith('/query')){
     const row=await (await read('https://api.notion.com/v1/pages/'+source.id)).json();
     const sale=structuredClone(row);sale.id=customer;
     sale.properties['訂單號'].title[0].plain_text='QA-018';
     sale.properties['訂單類型']={select:{name:'國外'}};
     const sibling=structuredClone(sale);sibling.id=other;sibling.properties['成品'].relation=[{id:id()}];
     if(flags.stale)sale.properties['訂購數量'].number=105;
     if(flags.short)sale.properties['狀態'].select.name=row.properties['狀態'].select.name='待領料';
     return Response.json({results:[sale,sibling,row],has_more:false});
   }
   if(u.searchParams.get('notion_page_id')?.startsWith('in.'))return Response.json([{...f.parent,notion_page_id:source.productId}]);
   if(/\/(bom_headers|bom_items)$/.test(u.pathname)||(flags.short&&u.pathname.endsWith('/pick_lists')))return Response.json([]);
   if(/\/(pick_lists|pick_items)$/.test(u.pathname)){
     const rows=await (await read(url,opt)).json();
     const pick=(await (await read('https://db.invalid/rest/v1/pick_lists?organization_id=eq.'+f.env.SUPABASE_ORGANIZATION_ID)).json())[0];
     return Response.json(rows.map(r=>u.pathname.endsWith('/pick_lists')?{...r,source_order_notion_page_id:source.id}:{...r,pick_list_id:pick?.id,material_id:f.child.id}));
   }
   return read(url,opt);
 };
 const act=(type,version,extra={})=>({type,workUnitId:unit,orderId:source.id,requestId:id(),expectedVersion:version,quantityDelta:0,occurredAt:new Date().toISOString(),...extra});
 const send=c=>call('/api/workstation/events?view=floor','production',c);
 if(!unstarted){
   await send(act('start',0,{requestId:unit,productionLine:'line1',crewSize:3,workNote:'PRIVATE-NOTE'}));
   const report=act('report',2,{quantityDelta:20});
   await send(report);await send(report);
 }
 await call('/api/workstation/orders?planning=1','manager');
 const db=f.db();
 db.prepare('INSERT INTO floor_order_links (customer_id,assembly_id,body) VALUES (?,?,?)').run(customer,source.id,JSON.stringify({id:source.id,number:source.number}));
 return {...f,customer,other,flags,db,act,sendReport:()=>send(act('report',3,{quantityDelta:10}))};
}
module.exports=scenario;
if(require.main===module)require('node:test').test('MES shared case queue respects department, retry, evidence and closure without changing production',async t=>{
 const f=await scenario();t.after(f.close);
 const read=role=>f.call('/api/manager/cases',role);
 const tasks=role=>f.call('/api/manager/tasks',role);
 const count=()=>f.db.prepare('SELECT total_changes() n').get().n,n=count();
 for(const role of ['purchase','warehouse','production','qc','sales','ai'])await f.call('/api/manager/cases',role,null,403);
 await f.call('/api/manager/cases','manager',{},405);
 const {day}=await read('manager'),caseId=id();
 const cmd={action:'case-create',day,requestId:caseId,orderId:f.source.id,expectedVersion:0,
  issue:'確認包材交期',owner:'採購',due:day,next:'回覆到貨日',reviewAt:'',status:'待接手',evidence:''};
 const save=payload=>f.call('/api/manager/record','manager',payload);
 await save(cmd);await save(cmd);
 assert.equal((await read('vic')).cases.length,1);
 assert.equal((await tasks('qc')).cases.length,0);
 assert.equal((await tasks('purchase')).cases[0].orderId,f.source.id);
 const accept={action:'task-accept',id:caseId,day,requestId:id(),expectedVersion:1};
 await f.call('/api/manager/task-reply','warehouse',accept,404);
 await f.call('/api/manager/task-reply','purchase',accept);
 const reply={...accept,action:'task-reply',requestId:id(),expectedVersion:2,text:'已聯繫供應商',supplierEta:day};
 await f.call('/api/manager/task-reply','purchase',reply);
 await f.call('/api/manager/task-reply','purchase',reply);
 const [item]=(await read('manager')).cases;
 assert.equal(item.status,'待驗證');assert.equal(item.activity.length,3);assert.equal(item.activity.at(-1).supplierEta,day);
 await save({...cmd,id:caseId,requestId:id(),action:'case-update',expectedVersion:3,status:'已結案',evidence:'QA-驗證紀錄'});
 assert.equal((await read('vic')).cases.length,0);
 assert.equal((await tasks('purchase')).cases[0].evidence,'QA-驗證紀錄');
 assert.equal(count(),n);
});
if(require.main===module)require('node:test').test('MES distinct cases on one work order retain departmental ownership through reassignment',async t=>{
 const f=await scenario();t.after(f.close);
 const list=async role=>(await f.call('/api/manager/tasks',role)).cases;
 const {day}=await f.call('/api/manager/cases','manager');
 const save=(cmd,status=200)=>f.call('/api/manager/record','vic',cmd,status);
 const job={action:'case-create',requestId:id(),expectedVersion:0,orderId:f.source.id,
   day,due:day,issue:'原料短缺',owner:'採購',next:'查回廠日',reviewAt:'',evidence:'',status:'待接手'};
 await save(job);
 await save({...job,requestId:id()},409);
 const other={...job,requestId:id(),issue:'包材待核對',owner:'包材倉',next:'核對數量'};
 await save(other);
 assert.deepEqual((await list('warehouse')).map(c=>c.id),[other.requestId]);
 assert.deepEqual((await list('purchase')).map(c=>c.id),[job.requestId]);
 const update={...job,action:'case-update',id:job.requestId,requestId:id(),expectedVersion:1,status:'已結案'};
 await save(update,422);
 const change={...update,owner:'品管',next:'確認來料品質',requestId:id(),status:'處理中'};
 await save(change);await save(change);
 assert.equal((await list('purchase')).length,0);
 const [qc]=await list('qc');
 assert.equal(qc.status,'待接手');assert.equal(qc.activity.length,2);assert.equal(qc.version,2);
 const accept={action:'task-accept',requestId:id(),id:job.requestId,day,expectedVersion:2};
 await f.call('/api/manager/task-reply','purchase',accept,404);
 await f.call('/api/manager/task-reply','qc',accept);
 assert.equal((await list('qc'))[0].status,'處理中');
 assert.equal((await list('warehouse'))[0].version,1);
});
if(require.main===module)require('node:test').test('CRM confirmed draft -> ERP pending issue -> MES and floor planning; reconcile lost receipt',async t=>{
 const f=await fixture();t.after(f.close);
 const read=global.fetch, pages=[], order={orderNo:'QA-MES-001',currency:'USD',unitPrice:10,productCode:'QA-1',customerName:'QA',customerId:id(),customerNumber:'2602QA001',orderDate:'2025-12-31',quantity:100,deadline:'2027-01-15',productPageId:f.source.productId};
 global.fetch=async(url,opt={})=>{
   const u=new URL(url);
   if(u.pathname==='/rest/v1/erp_supply_jobs'){assert.equal(opt.method||'GET','GET');return Response.json([]);}
   if(u.pathname==='/rest/v1/materials'&&u.searchParams.get('sku')==='ilike.QA-1')return Response.json([{sku:'QA-1',notion_page_id:f.source.productId}]);
   if(u.pathname==='/v1/databases/19fff6f4-24bb-80fe-b265-c62fa39c814c/query'){
     const properties={Name:{title:[{plain_text:'QA'}]},'客戶編號':{rich_text:[{plain_text:'2602QA001'}]}};
     return Response.json({results:[{object:'page',id:order.customerId,parent:{database_id:u.pathname.split('/')[3]},properties}],has_more:false});
   }
   if(u.pathname.endsWith('/query'))return Response.json({results:pages,has_more:false});
   if(u.pathname==='/v1/pages'&&opt.method==='POST'){
     const page={...JSON.parse(opt.body),object:'page',id:id()};
     const title=page.properties['訂單號'].title[0];title.plain_text=title.text.content;
     pages.push(page);
     throw Error('lost receipt');
   }
   if(u.searchParams.get('notion_page_id')?.startsWith('in.'))return Response.json([{...f.parent,notion_page_id:f.source.productId}]);
   if(/\/(bom_headers|bom_items|pick_lists)$/.test(u.pathname))return Response.json([]);
   return read(url,opt);
 };
 const submit=async(o,status)=>{
   const r=await f.send(new Request('https://erp.invalid/api/orders/create',{method:'POST',headers:{Authorization:'Bearer fixture','Content-Type':'application/json'},body:JSON.stringify({order:o})}));
   const body=await r.json();assert.equal(r.status,status,JSON.stringify(body));return body;
 };
 await submit(order,403);assert.equal(pages.length,0);
 f.env.NOTION_TOKEN='fixture'; // Existing trusted CRM bearer, never a browser-supplied role.
 await submit(order,500);assert.equal(pages.length,1);
 const retry=await submit(order,200);
 assert.equal(retry.idempotent,true);assert.equal(retry.orderId,pages[0].id);
 await submit({...order,productPageId:id()},400);
 for(const extra of [{quantity:101},{customerName:'QA-2'},{deadline:'2027-01-16'}]){
   assert.match((await submit({...order,...extra},409)).error,/未新增/);
 }
 assert.equal(pages.length,1);
 const planning=await f.call('/api/workstation/orders?planning=1','manager');
 assert.equal(planning.orders[0].id,retry.orderId);
 const mes=(await f.call('/api/workstation/mes','production')).orders[0];
 assert.equal(mes.status,'待領料');assert.equal(mes.id,retry.orderId);assert.equal(mes.done,null);
 const summary=(await f.call('/api/orders/list','sales')).orders[0].mes;
 assert.equal(summary.material,mes.material);assert.equal(summary.status,mes.status);
});
if(require.main===module)require('node:test').test('MES: floor report -> ERP + CRM, exact identity, no writes, fail closed',async t=>{
 const f=await scenario();t.after(f.close);
 const path='/api/workstation/mes',crm='/api/orders/list?limit=500';
 const count=()=>f.db.prepare('SELECT total_changes() n').get().n;
 const n=count();await f.call(path,'',null,401);await f.call(path,'invalid',null,403);await f.call(path,'manager',{},405);
 const erp=await f.call(path,'vic');
 const row=erp.orders.find(x=>x.id===f.customer);
 assert.equal(row.outside?.[0]?.number,'SC-QA');
 assert.equal(row.outside[0].supplier,undefined);
 assert.equal(row.done,20);assert.equal(row.sent,0);assert.equal(row.workId,f.source.id);
 assert.equal(row.batches[0].done,20);
 assert.equal(erp.orders.find(x=>x.id===f.other).done,null);
 assert.equal((await f.call(path,'sales')).orders.find(x=>x.id===f.customer).batches.length,0);
 const feed=async()=> (await f.call(crm,'sales')).orders;
 const records=await feed(),m=records.find(x=>x.id===f.customer).mes;
 assert.equal(m.outside,undefined);
 assert.equal(m.done,20);assert.equal(records.find(x=>x.id===f.source.id).mes,undefined);
 assert.doesNotMatch(JSON.stringify(m),/PRIVATE|crew|batches|workId|note|stock|lines/i);
 assert.equal(count(),n);
 await f.sendReport();assert.equal((await feed()).find(x=>x.id===f.customer).mes.done,30);
 const rework=f.act('rework_open',4,{reworkQuantity:3,reason:'QA-檢查'});
 const receipt=await f.call('/api/workstation/events','manager',rework);
 const pending=(await feed()).find(x=>x.id===f.customer).mes;
 assert.equal(pending.done,30);assert.equal(pending.rework,3);
 const repair=f.act('rework_done',5,{reworkQuantity:2,reworkEventId:receipt.batches[0].rework.eventId});
 await f.call('/api/workstation/events?view=floor','production',repair);
 await f.call('/api/workstation/events?view=floor','production',repair);
 const repaired=(await f.call(path,'manager')).orders.find(x=>x.id===f.customer);
 assert.equal(repaired.rework,1);assert.equal(repaired.done,30);
 assert.equal((await feed()).find(x=>x.id===f.customer).mes.rework,1);
 f.flags.stale=true;
 assert.equal((await feed()).find(x=>x.id===f.customer).mes.review,true);
 f.flags.stale=false;f.env.PRODUCTION_SCHEDULE_GUARD.get=()=>{throw Error('offline')};
 assert.equal((await feed()).find(x=>x.id===f.customer).mes,undefined);
 await f.call(path,'vic',null,503);
});
