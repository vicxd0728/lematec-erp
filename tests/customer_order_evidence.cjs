const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const scenario=require('./mes_projection.cjs');
const orders='50b7ce68-437e-431f-9a4f-a0d0d65a7b25',master='19fff6f4-24bb-80fe-b265-c62fa39c814c';
const scope='/api/orders/list?scope=customer';
const code='2602QA001';
test('contract probe authenticates but never reads orders, stock rows, customer pages or MES',async t=>{
 const f=await require('./instructions.cjs')();t.after(f.close);
 const calls=[],read=global.fetch;
 global.fetch=async(url,opt)=>{calls.push([new URL(url).pathname,opt?.method||'GET']);return read(url,opt);};
 const get=(path,headers)=>f.send(new Request('https://erp.invalid'+path,{headers}));
 const path=scope+'&contract=1',headers={Authorization:'Bearer fixture'};
 assert.equal((await get(path,{})).status,401);
 assert.equal(calls.length,0);
 const reply=await get(path,headers);
 assert.equal(reply.status,200);assert.equal(reply.headers.get('cache-control'),'no-store');
 assert.deepEqual(await reply.json(),{orderEvidenceVersion:1,orderPricingVersion:1,customerFeed:true});
 assert.equal(calls.length,1);assert.equal(calls[0][1],'GET');
 assert.match(calls[0][0],/^\/v1\/databases\/[0-9a-f-]+$/);assert.ok(!calls[0][0].includes(orders));
 assert.equal((await get('/api/orders/list?contract=1',headers)).status,400);
 assert.equal(calls.length,2);
});
test('CRM order evidence: unique master, dates, no guessing, no fan-out or business updates',async t=>{
 const f=await scenario();t.after(f.close);
 const read=global.fetch,person=randomUUID(),dates={},lookups=[];
 let mode='ok',label=code,kind='國外';
 const record=id=>({id,object:'page',parent:{database_id:master},properties:{
  '客戶編號':{type:'rich_text',rich_text:[{plain_text:code}]},Name:{title:[{plain_text:'PRIVATE'}]}
 }});
 const changes=()=>f.db.prepare('SELECT total_changes() n').get().n;
 const before=changes();
 global.fetch=async (url,options={})=>{
  const u=new URL(url);
  if(u.pathname==='/v1/databases/'+master+'/query'){
   lookups.push([options.method,options.headers.Authorization,JSON.parse(options.body),u.searchParams.get('filter_properties')]);
   if(mode==='denied')return Response.json({},{status:403});
   if(mode==='timeout')throw new DOMException('timeout','TimeoutError');
   const pages=mode==='absent'?[]:[record(person)];
   if(mode==='duplicate')pages.push(record(randomUUID()));
   if(mode==='wrong')pages[0].parent.database_id=orders;
   if(mode==='mismatch')pages[0].properties['客戶編號'].rich_text[0].plain_text='2602QA002';
   return Response.json({results:pages,has_more:mode==='incomplete'});
  }
  if(u.pathname==='/v1/databases/'+orders+'/query'){
   const body=await (await read(url,options)).json();
   for(const p of body.results.filter(x=>x.id!==f.source.id)){
    Object.assign(p.properties,{'訂單類型':{select:{name:kind}},'客戶名稱':{select:{id:randomUUID(),name:label}},
     '交期':{date:{start:'2030-01-01'}},'實際出貨日':{date:{start:'2029-12-30'}},
     'PI 日期':{type:'date',date:{start:'2029-10-01'}},...dates});
    p.created_time='2029-09-01T01:02:03Z';
   }
   return Response.json(body);
  }
  return read(url,options);
 };
 const get=async()=>{
  const feed=await f.call(scope,'sales');
  assert.equal(feed.orderEvidenceVersion,1);assert.equal(feed.count,2);assert.equal(feed.truncated,false);
  assert.deepEqual(new Set(feed.orders.map(r=>r.id)),new Set([f.customer,f.other]));
  const sale=feed.orders.find(r=>r.id===f.customer);
  assert.equal(sale.mes.done,20);
  assert.ok(!JSON.stringify(sale).includes('PRIVATE'));
  return sale;
 };
 const old=await f.call('/api/orders/list?limit=1','sales');
 assert.equal('orderEvidenceVersion' in old,false);assert.equal(old.count,1);assert.equal('customerId' in old.orders[0],false);assert.equal(lookups.length,0);
 const r=await get();
 assert.equal(r.customerId,person);assert.equal(r.customerIdGap,null);
 assert.equal(r.customerNumber,code);assert.equal(r.orderDate,null);assert.equal(r.orderDateGap,'missing_order_date');
 assert.equal(r.customerIdSource,'overseas.客戶編號');
 assert.deepEqual(lookups,[['POST','Bearer fixture',{filter:{or:[{property:'客戶編號',rich_text:{equals:code}}]},page_size:100},']ciP']]);
 for(const [m,gap] of Object.entries({duplicate:'ambiguous_customer_number',absent:'customer_not_found',wrong:'master_unavailable',mismatch:'master_unavailable',denied:'master_unavailable',timeout:'master_unavailable',incomplete:'master_unavailable'})){
  mode=m;const row=await get();
  assert.equal(row.customerId,null);assert.equal(row.customerIdGap,gap);assert.equal(row.customerNumber,code);
 }
 const n=lookups.length;
 label='QA '+code;mode='ok';
 const byName=await get();assert.equal(byName.customerId,null);assert.equal(byName.customerNumber,null);
 kind='國內';label='測試（K0001）';
 const domestic=await get();assert.equal(domestic.customerNumber,null);assert.equal(domestic.customerNumberCandidate,'K0001');
 dates['下單日期']={type:'date',date:{start:'2028-02-29'}};
 const dated=await get();assert.equal(dated.orderDate,'2028-02-29');assert.equal(dated.orderDateSource,'下單日期');
 assert.equal(dated.customerIdGap,'domestic_master_pending');
 assert.equal(dated.customerId,null);assert.equal(dated.customerNumber,null);assert.equal(dated.customerNumberCandidate,null);
 label='K0001';const pending=await get();assert.equal(pending.customerNumber,null);
 label='測試（K0001）';
 dates['訂單日期']={type:'date',date:{start:'2028-01-02'}};
 assert.equal((await get()).orderDateGap,'invalid_or_conflicting_date');
 delete dates['訂單日期'];dates['下單日期'].date.start='2029-02-29';
 assert.equal((await get()).orderDate,null);
 assert.equal(lookups.length,n);assert.equal(changes(),before);
 kind='國外';label='QA';
 const rich=plain_text=>({type:'rich_text',rich_text:[{plain_text}]});
 dates['客戶主檔ID']=rich(person);dates['客戶編號']=rich(code);
 const explicit=await get();assert.equal(explicit.customerId,person);
 assert.equal(explicit.customerNumberSource,'客戶編號');
 dates['客戶主檔ID']=rich(randomUUID());
 const conflict=await get();assert.equal(conflict.customerId,null);assert.equal(conflict.customerNumber,null);
 assert.equal(conflict.customerIdGap,'customer_master_mismatch');
 label='2602QA002';assert.equal((await get()).customerIdGap,'conflicting_customer_fields');
 label=code;dates['客戶主檔ID']=rich(person);mode='duplicate';
 const dup=await get();assert.equal(dup.customerNumber,null);assert.equal(dup.customerId,null);
 assert.equal(changes(),before);
});
