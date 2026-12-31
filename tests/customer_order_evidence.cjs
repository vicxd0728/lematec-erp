const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const scenario=require('./mes_projection.cjs');
const orders='50b7ce68-437e-431f-9a4f-a0d0d65a7b25',master='19fff6f4-24bb-80fe-b265-c62fa39c814c';
const scope='/api/orders/list?scope=customer';
const code='2602QA001';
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
  assert.equal(feed.count,2);assert.equal(feed.truncated,false);
  assert.deepEqual(new Set(feed.orders.map(r=>r.id)),new Set([f.customer,f.other]));
  const sale=feed.orders.find(r=>r.id===f.customer);
  assert.equal(sale.mes.done,20);
  assert.ok(!JSON.stringify(sale).includes('PRIVATE'));
  return sale;
 };
 const old=await f.call('/api/orders/list?limit=1','sales');
 assert.equal(old.count,1);assert.equal('customerId' in old.orders[0],false);assert.equal(lookups.length,0);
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
 dates['訂單日期']={type:'date',date:{start:'2028-01-02'}};
 assert.equal((await get()).orderDateGap,'invalid_or_conflicting_date');
 delete dates['訂單日期'];dates['下單日期'].date.start='2029-02-29';
 assert.equal((await get()).orderDate,null);
 assert.equal(lookups.length,n);assert.equal(changes(),before);
});
