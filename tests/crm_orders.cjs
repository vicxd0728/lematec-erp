const test=require('node:test'),assert=require('node:assert/strict'),fixture=require('./instructions.cjs'),id=require('node:crypto').randomUUID;
async function setup(t){
 const f=await fixture(),pages=[];t.after(f.close);
 f.env.NOTION_TOKEN='fixture';
 const base=global.fetch;
 let patches=0;
 global.fetch=async(url,opts={})=>{
   const u=new URL(url);
   if(u.pathname.endsWith('/query'))return Response.json({results:pages,has_more:false});
   if(u.pathname==='/v1/pages'&&opts.method==='POST'){
     await new Promise(resolve=>setTimeout(resolve,10));
     const row={...JSON.parse(opts.body),object:'page',id:id(),last_edited_time:'2026-01-02T01:00:00Z'};
     pages.push(row);return Response.json(row);
   }
   const page=pages.find(p=>u.pathname==='/v1/pages/'+p.id);
   if(page){
     if(opts.method==='PATCH'){
       patches++;Object.assign(page.properties,JSON.parse(opts.body).properties);page.last_edited_time='2026-01-02T02:00:00Z';
     }
     return Response.json(page);
   }
   if(/\/(bom_headers|bom_items|pick_lists)$/.test(u.pathname))return Response.json([]);
   return base(url,opts);
 };
 const post=async(path,body,role='')=>{
    const res=await f.send(new Request('https://erp.invalid/api/orders/'+path,{method:'POST',headers:{Authorization:'Bearer fixture','X-ERP-Role':role,'Content-Type':'application/json'},body:JSON.stringify(body)}));
    return {status:res.status,data:await res.json()};
 };
 const order={orderNo:'QA-SYNC',productPageId:f.source.productId,quantity:10,customerName:'QA',deadline:'2026-01-02',unitPrice:10,note:'A'};
 const create=(changes={},artifactId='X',appendLine=false)=>post('create',{order:{...order,...changes},artifactId,appendLine});
 const ship=(row)=>({operation:'update-status',operationId:id(),orderId:row.id,orderNo:order.orderNo,
   humanConfirmed:true,expectedStatus:'待出貨',status:'已完成',expectedUpdatedAt:row.last_edited_time,shipDate:'2026-01-02'});
 return {f,post,pages,create,ship,patches:()=>patches};
}
module.exports=setup;
if(require.main===module){
 test('concurrent duplicate, lost receipt, changed contents and explicit sibling',async t=>{
  const {pages,create}=await setup(t);
  const pair=await Promise.all([create(),create()]);
  assert.equal(pages.length,1);assert.ok(pair.some(r=>r.status===200));
  assert.equal((await create()).data.orderId,pages[0].id);
  for(const change of [{unitPrice:29},{note:'B'},{orderNo:'changed'},{quantity:1}])assert.equal((await create(change)).status,409);
  const sibling={productPageId:id()};
  assert.equal((await create(sibling,'Y')).status,409);
  assert.equal((await create(sibling,'Y',true)).status,200);
  assert.equal((await create(sibling,'Y',true)).data.orderId,pages[1].id);
  assert.equal((await create({productPageId:id(),customerName:'Other'},'Z',true)).status,409);
  assert.equal(pages.length,2);
 });
 test('only the expected version of the exact shipping order may complete, replay no extra PATCH',async t=>{
   const {pages,create,ship,post,patches}=await setup(t);
   await create();await create({productPageId:id()},'Y',true);
   const row=pages[1],b=ship(row);
   const send=(changes={},role)=>post('update',{...b,...changes},role);
   assert.equal((await send()).status,409);
   row.properties['狀態'].select.name='待出貨';
   assert.equal((await send({},'ai')).status,403);
   for(const change of [{status:'取消'},{humanConfirmed:false},{shipDate:'2026-02-31'},{expectedUpdatedAt:'2025-12-31'},{orderNo:'other'}])
      assert.ok((await send(change)).status>=400);
   const pair=await Promise.all([send(),send()]);
   assert.ok(pair.some(r=>r.data.updated===true),JSON.stringify(pair));
   assert.equal((await send()).data.readBack,true);
   assert.equal(row.properties['實際出貨日'].date.start,b.shipDate);
   assert.equal(row.properties['狀態'].select.name,'已完成');
   assert.equal(pages[0].properties['狀態'].select.name,'待領料');
   row.properties['狀態'].select.name='待檢驗';
   assert.equal((await send()).status,409);
   assert.equal(patches(),1);
 });
 test('customer feed keeps earlier open customer orders and excludes assembly and marketplace',async t=>{
   const {pages,create,f}=await setup(t);await create();
   for(let i=0;i<500;i++){const p=structuredClone(pages[0]);p.id=id();p.properties['狀態'].select.name='已完成';p.last_edited_time='2026-01-04T00:00:00Z';pages.push(p);}
   for(const name of ['SFG','半成品','蝦皮','']){const p=structuredClone(pages[0]);p.id=id();p.properties['訂單類型'].select.name=name;p.properties['訂單號'].title[0].text.content='SFG-QA';pages.push(p);}
   const result=await f.call('/api/orders/list?scope=customer','sales');
   assert.equal(result.orders.length,501);assert.equal(result.orders.at(-1).id,pages[0].id);
   assert.equal(result.truncated,false);
 });
 test('completed assembly still supplies confirmed quantity without creating a dispatchable job',async t=>{
   const f=await require('./mes_projection.cjs')();t.after(f.close);
   const base=global.fetch;
   global.fetch=async(url,opts)=>{
     const result=await base(url,opts),path=new URL(url).pathname;
     if(path.endsWith('/query')){
       const p=await result.json();for(const r of p.results)if(r.id===f.source.id)r.properties['狀態'].select.name='已完成';
       return Response.json(p);
     }
     if(path.endsWith('/'+f.source.id)){
       const r=await result.json();r.properties['狀態'].select.name='已完成';return Response.json(r);
     }
     return result;
   };
   const crm=(await f.call('/api/orders/list?scope=customer','sales')).orders.find(o=>o.id===f.customer);
   assert.equal(crm.mes.done,20);
   const mes=(await f.call('/api/workstation/mes','vic')).orders;
   assert.equal(mes.find(o=>o.id===f.customer).done,20);
   assert.equal(mes.some(o=>o.id===f.source.id),false);
 });
}
