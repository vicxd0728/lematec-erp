const test=require('node:test'),assert=require('node:assert/strict'),fixture=require('./instructions.cjs'),id=require('node:crypto').randomUUID;
async function setup(t){
 const f=await fixture(),pages=[];t.after(f.close);
 f.env.NOTION_TOKEN='fixture';
 const base=global.fetch;
 const products=new Map([['QA-1',f.source.productId],['QA-2',id()]]);
 let patches=0;
 global.fetch=async(url,opts={})=>{
   const u=new URL(url);
   if(u.pathname==='/rest/v1/materials'&&u.searchParams.get('sku')?.startsWith('ilike.')){const sku=u.searchParams.get('sku').slice(6).toUpperCase();return Response.json(products.has(sku)?[{sku,notion_page_id:products.get(sku)}]:[]);}
   if(u.pathname==='/v1/databases/19fff6f4-24bb-80fe-b265-c62fa39c814c/query'){
     const properties={Name:{title:[{plain_text:'QA'}]},'客戶編號':{rich_text:[{plain_text:'2602QA001'}]}};
     return Response.json({results:[{object:'page',id:order.customerId,parent:{database_id:u.pathname.split('/')[3]},properties}],has_more:false});
   }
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
 const order={orderNo:'QA-SYNC',currency:'USD',productCode:'QA-1',productPageId:f.source.productId,quantity:10,customerName:'QA',customerId:id(),customerNumber:'2602QA001',orderDate:'2025-12-31',deadline:'2026-01-02',unitPrice:10,note:'A'};
 const create=(changes={},artifactId='X',appendLine=false)=>post('create',{order:{...order,...changes},artifactId,appendLine});
 const ship=(row)=>({operation:'update-status',operationId:id(),orderId:row.id,orderNo:order.orderNo,
   humanConfirmed:true,expectedStatus:'待出貨',status:'已完成',expectedUpdatedAt:row.last_edited_time,shipDate:'2026-01-02'});
 return {products,f,post,pages,create,ship,order,patches:()=>patches};
}
module.exports=setup;
if(require.main===module){
 test('new price, currency and exact SKU required before any write or claim',async t=>{
   const {pages,create,order}=await setup(t);
   for(const change of [{unitPrice:null},{unitPrice:''},{unitPrice:'0'},{unitPrice:0},{unitPrice:-1},
    {unitPrice:0,zeroPriceReason:'other'},{zeroPriceReason:'replacement'},{currency:'$'},{currency:undefined},
    {productCode:'QA-2'},{productCode:'QA-01'},{productCode:''},{productPageId:id()},{orderPricingVersion:2}]){
      const r=await create(change);assert.equal(r.status,400,JSON.stringify(change));
      assert.equal(r.data.code,'order_rejected_before_write');assert.equal(pages.length,0);
   }
   const r=await create({orderPricingVersion:1,productCode:'qa-1',productPageId:undefined});
   assert.equal(r.status,200);assert.equal(r.data.productPageId,order.productPageId);
   assert.equal(r.data.orderPricingVersion,1);assert.equal(r.data.zeroPriceReason,null);
   for(const k of ['unitPrice','currency','productCode'])assert.equal(r.data[k],order[k]);
   assert.equal((await create()).data.idempotent,true);
   assert.equal((await create({productPageId:undefined,productCode:'QA-2',currency:'TWD'},'Y',true)).status,409);
   assert.equal(pages.length,1);
 });
 for(const reason of ['sample','replacement'])test('explicit free '+reason+' survives lost receipt and retries',async t=>{
   const {create,pages}=await setup(t);
   const original=global.fetch;
   global.fetch=async(url,opt)=>{
     const res=await original(url,opt);
     if(new URL(url).pathname!=='/v1/pages')return res;
     const page=await res.json();delete page.properties['零價原因'];return Response.json(page);
   };
   const change={unitPrice:0,zeroPriceReason:reason};
   assert.equal((await create(change)).status,502);
   const r=await create(change);
   assert.equal(r.data.idempotent,true);assert.equal(r.data.unitPrice,0);
   assert.equal(r.data.zeroPriceReason,reason);assert.equal(pages.length,1);
   assert.equal((await create()).status,409);
 });
 test('v624 recovery has evidence but no pricing flag and no new line',async t=>{
   const {create,pages,order}=await setup(t);
   const old={productCode:undefined,currency:undefined};
   assert.equal((await create(old)).status,400);
   assert.equal((await create({},'seed')).status,200);
   for(const key of ['建單料號','零價原因','交易幣別'])delete pages[0].properties[key];
   const r=await create(old);
   assert.equal(r.data.legacyReceipt,false);assert.equal(r.data.idempotent,true);
   assert.equal(r.data.orderPricingVersion,null);
   for(const k of ['orderDate','customerId','customerNumber'])assert.equal(r.data[k],order[k]);
   assert.equal((await create(old)).data.orderId,r.data.orderId);assert.equal(pages.length,1);
 });
 test('customer feed distinguishes paid, free and legacy lines',async t=>{
   const {f,create,pages}=await setup(t);
   assert.equal((await create()).status,200);
   assert.equal((await create({productCode:'QA-2',productPageId:undefined,unitPrice:0,zeroPriceReason:'sample'},'line2',true)).status,200);
   const get=async()=>{
     const r=await f.send(new Request('https://erp.invalid/api/orders/list?scope=customer',{headers:{Authorization:'Bearer fixture'}}));
     const data=await r.json();assert.equal(r.status,200,JSON.stringify(data).slice(0,240));assert.equal(data.orderPricingVersion,1);
     return pages.map(page=>data.orders.find(row=>row.id===page.id));
   };
   const [a,b]=await get();
   assert.deepEqual([a.orderPricingVersion,a.productCode,a.currency,a.unitPrice,a.zeroPriceReason],[1,'QA-1','USD',10,null]);
   assert.deepEqual([b.orderPricingVersion,b.productCode,b.currency,b.unitPrice,b.zeroPriceReason],[1,'QA-2','USD',0,'sample']);
   for(const key of ['建單料號','零價原因','交易幣別'])delete pages[1].properties[key];
   const old=(await get())[1];assert.equal(old.orderPricingVersion,null);assert.equal(old.zeroPriceReason,null);assert.equal(old.unitPrice,0);
 });
 test('ERP proxy checks both Notion parent IDs, rejects ambiguous and mismatched buyers, excludes assembly and Shopee',async t=>{
   const {order,f,pages}=await setup(t);
   const previous=global.fetch;
   const domestic='987033cc-2ce6-48d3-9557-ed936dd42904';
   let duplicates=false;
   global.fetch=async(url,opt)=>{
     if(new URL(url).pathname==='/v1/databases/'+domestic+'/query'){
       const page={object:'page',id:order.customerId,parent:{database_id:domestic},
         properties:{'客戶名稱':{title:[{plain_text:'QA'}]},'客戶編號':{rich_text:[{plain_text:'K0001'}]}}};
       return Response.json({results:duplicates?[page,{...page,id:id()}]:[page],has_more:false});
     }
     return previous(url,opt);
   };
   const rich=content=>({rich_text:[{text:{content}}]});
   const priced={'訂單號':{title:[{text:{content:'QA-A'}}]},'建單料號':rich('QA-1'),'交易幣別':rich('TWD'),'產品單價':{number:4},'成品':{relation:[{id:order.productPageId}]},'訂購數量':{number:1}};
   const fields={...priced,'訂單類型':{select:{name:'國內'}},'客戶名稱':{select:{name:'QA'}},'客戶主檔ID':rich(order.customerId),'客戶編號':rich('K0001'),'下單日期':{date:{start:'2024-02-29'}}};
   const send=async(properties,parent={database_id:'50b7ce68-437e-431f-9a4f-a0d0d65a7b25'},scope='')=>{
     const res=await f.send(new Request('https://erp.invalid/api/notion',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
       token:'fixture',role:'sales',method:'POST',endpoint:'pages',scope,body:{parent,properties}
     })}));
     return res.status;
   };
   assert.equal(await send({...fields,'下單日期':undefined}),400);
   assert.equal(await send({...fields,'客戶主檔ID':rich(id())},{data_source_id:'bf774ae7-f7a8-4748-978f-2b3da11bd8b1'}),400);
   assert.equal(await send({...fields,'客戶名稱':{select:{name:'— 選擇國內客戶 —'}}}),400);
   duplicates=true;assert.equal(await send(fields),400);assert.equal(pages.length,0);
   duplicates=false;assert.equal(await send(fields),200);
   assert.equal(await send(fields),409);
   assert.equal(await send({...fields,'產品單價':{number:null}}),400);
   assert.equal(await send({...fields,'交易幣別':rich('USD')}),409);
   assert.equal(await send({...fields,'建單料號':rich('QA-2')}),400);assert.equal(pages.length,1);
   for(const name of ['半成品','蝦皮'])assert.equal(await send({'訂單類型':{select:{name}}}),200);
   assert.equal(pages.length,3);
   const pending='domestic_customer_pending';
   const noId={...priced,'訂單號':{title:[{text:{content:'QA-B'}}]},'訂單類型':{select:{name:'國內'}},'客戶名稱':{select:{name:'原單名稱 (A0001)'}},'下單日期':fields['下單日期']};
   assert.equal(await send(noId),400);
   assert.equal(await send(fields,undefined,pending),400);
   assert.equal(await send({...noId,'訂單類型':{select:{name:'國外'}}},undefined,pending),400);
   assert.equal(await send(noId,undefined,pending),200);assert.equal(pages.length,4);
   assert.ok(!('客戶主檔ID' in pages[3].properties));
   const raw=global.fetch;
   let sends=0,visible=false;
   global.fetch=async(url,opt)=>{
     const path=new URL(url).pathname;
     if(path==='/v1/pages'){sends++;await raw(url,opt);throw Error('receipt lost');}
     if(path.includes('50b7ce68')&&!visible)return Response.json({results:[],has_more:false});
     return raw(url,opt);
   };
   const lost={...fields,'訂單號':{title:[{text:{content:'QA-LOSS'}}]}};
   assert.equal(await send(lost),502);
   assert.equal(await send(lost),502);assert.equal(sends,1);
   visible=true;assert.equal(await send(lost),409);assert.equal(sends,1);

 });
 test('CRM new orders require a valid original day, number and verified master before claim',async t=>{
  const {pages,create}=await setup(t);
  for(const change of [{orderDate:''},{orderDate:'2026-02-29'},{customerId:id()},{customerName:'Other'},{customerNumber:'999TTT'},{customerNumber:'2602QA002'},
    {customerId:undefined,customerNumber:undefined,orderDate:undefined}]){
    const response=await create(change);
    assert.equal(response.status,400);assert.equal(response.data.code,'order_rejected_before_write');assert.equal(pages.length,0);
  }
  assert.equal((await create()).status,200);
  assert.equal(pages.length,1);assert.equal(pages[0].properties['下單日期'].date.start,'2025-12-31');
 });
 test('a 200 with missing evidence is not a receipt, retry only reconciles the existing line',async t=>{
   const {pages,create,order}=await setup(t);
   const read=global.fetch;
   global.fetch=async(url,opt)=>{
     const res=await read(url,opt);
     if(new URL(url).pathname!=='/v1/pages')return res;
     const body=await res.json();delete body.properties['下單日期'];return Response.json(body);
   };
   assert.equal((await create()).status,502);
   assert.equal(pages.length,1);
   const recovered=await create();
   assert.equal(recovered.status,200);assert.equal(recovered.data.idempotent,true);
   assert.equal(recovered.data.orderDate,order.orderDate);assert.equal(pages.length,1);
 });
 test('same ID with or without dashes is one request, legacy receipt recovery never creates',async t=>{
  const {pages,order,create}=await setup(t);
  const receipt=await create({customerId:order.customerId.replaceAll('-','').toUpperCase()});
  assert.equal(receipt.status,200);assert.equal(receipt.data.orderEvidenceVersion,1);
  assert.equal(receipt.data.legacyReceipt,false);
  for(const key of ['customerId','customerNumber','orderDate'])assert.equal(receipt.data[key],order[key]);
  assert.equal(pages[0].properties['客戶主檔ID'].rich_text[0].text.content,order.customerId);
  assert.equal((await create()).data.idempotent,true);
  const old={currency:undefined,productCode:undefined,customerId:undefined,customerNumber:undefined,orderDate:undefined};
  assert.equal((await create(old,'legacy')).status,409);
  for(const key of ['建單料號','零價原因','交易幣別','客戶主檔ID','客戶編號','下單日期'])delete pages[0].properties[key];
  const replay=await create(old,'legacy');
  assert.equal(replay.status,200);assert.equal(replay.data.orderId,pages[0].id);
  assert.equal(replay.data.idempotent,true);assert.equal(replay.data.legacyReceipt,true);
  for(const key of ['customerId','customerNumber','orderDate'])assert.equal(replay.data[key],null);
  assert.equal((await create({},'legacy')).status,409);
  assert.equal(pages.length,1);
 });
 test('concurrent duplicate, lost receipt, changed contents and explicit sibling',async t=>{
  const {pages,create}=await setup(t);
  const pair=await Promise.all([create(),create()]);
  assert.equal(pages.length,1);assert.ok(pair.some(r=>r.status===200));
  assert.equal((await create()).data.orderId,pages[0].id);
  for(const change of [{unitPrice:29},{note:'B'},{orderNo:'changed'},{quantity:1}])assert.equal((await create(change)).status,409);
  assert.equal((await create({orderDate:'2025-12-30',productPageId:undefined,productCode:'QA-2'},'other',true)).status,409);
  const sibling={productPageId:undefined,productCode:'QA-2'};
  assert.equal((await create(sibling,'Y')).status,409);
  assert.equal((await create(sibling,'Y',true)).status,200);
  assert.equal((await create(sibling,'Y',true)).data.orderId,pages[1].id);
  assert.equal((await create({productPageId:undefined,productCode:'QA-2',customerName:'Other'},'Z',true)).status,409);
  assert.equal(pages.length,2);
 });
 test('only the expected version of the exact shipping order may complete, replay no extra PATCH',async t=>{
   const {pages,create,ship,post,patches}=await setup(t);
   await create();await create({productPageId:undefined,productCode:'QA-2'},'Y',true);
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
 const products=new Map([['QA-1',f.source.productId],['QA-2',id()]]);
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
