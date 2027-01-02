const {test}=require('node:test'),assert=require('node:assert/strict');
const row=(id,planned,productId='aa')=>({id,planned,productId,number:'QA-001',kind:'domestic',erpStatus:'待領料'});
const base=()=>({materials:[{id:'a',notion_page_id:'aa',sku:'QA-X'},{id:'b',notion_page_id:'bb',sku:'QA-X'},{id:'c',notion_page_id:'cc',sku:'QA-KIT'}],
 balances:[{material_id:'a',quantity:500},{material_id:'b',quantity:500}],headers:[{id:'h',parent_material_id:'c'}],
 components:[],picks:[],pickItems:[]});
const check=async(rows,inputs)=>(await import('../erp-order-readiness.mjs')).buildOrderReadiness(rows,inputs);
test('same order number, unique UUIDs. One common gap without changing individual issue or quantities',async()=>{
 const a=[row('alpha',500),row('beta',500),row('gamma',400,'bb')],src=base(),copy=structuredClone(src);
 const out=await check(a,src);
 assert.deepEqual(out.map(o=>o.state),['pending','pending','pending']);
 assert.deepEqual(out[0].stockConflict,[{code:'QA-X',count:2,own:500,available:500,total:1000,gap:500}]);
 assert.deepEqual(out[0].stockConflict,out[1].stockConflict);
 assert.equal(out[2].stockConflict,undefined);
 assert.deepEqual(out,(await check([...a].reverse(),src)).reverse());assert.deepEqual(src,copy);
});
test('partial kit uses remaining demand only, aggregates repeated BOM component and respects held stock',async()=>{
 const src=base(),kit={...row('kit',100,'cc'),kind:'assembly',erpStatus:'生產中'};
 src.components=[0.0035,0.005].map(quantity=>({component_material_id:'a',bom_header_id:'h',quantity}));
 src.picks=[{id:'p',source_order_notion_page_id:'kit',production_quantity:100,status:'缺料待補',source_payload:{mode:'staged608',parent:'c'}}];
 src.pickItems=[{pick_list_id:'p',material_id:'a',required_quantity:0.85,picked_quantity:0.35}];
 src.balances[0].reserved_quantity=0.1;
 const [partial,other]=await check([kit,row('buyer',500)],src);
 assert.equal(partial.state,'partial');assert.equal(partial.stockConflict[0].own,0.5);
 assert.equal(other.stockConflict[0].gap,0.6);assert.equal(other.stockConflict[0].total,500.5);
 const [view]=await check([kit],{...src,preview:true});assert.equal(view.stockConflict,undefined);assert.equal(view.components[0].take,0.5);
 src.picks[0].status='已領料';src.pickItems[0].picked_quantity=0.85;
 assert.ok((await check([kit,row('buyer',500)],src)).every(o=>!o.stockConflict));
});
test('invalid BOM, stale or duplicate rows, exact balance and original shortages',async()=>{
 const src=base(),a=row('a',300),b=row('b',200);
 src.components=[{component_material_id:'a',bom_header_id:'h',quantity:1},{component_material_id:'bad',bom_header_id:'h',quantity:1}];
 const rows=await check([a,b,{...row('k',400,'cc'),kind:'assembly'}],src);
 assert.equal(rows[2].state,'review');assert.ok(rows.every(o=>!o.stockConflict));
 assert.ok((await check([a,{...a}],src)).every(o=>!o.stockConflict));
 const [x,y]=await check([a,row('b',700)],src);
 assert.equal(y.lines[0].missing,200);assert.equal(x.stockConflict[0].gap,500);assert.deepEqual(x.lines,[]);
});

test('one synthetic balance is shared by ERP, manager, floor and MES without exposing quantities to viewers',async t=>{
 const scenario=require('./mes_projection.cjs'),f=await scenario({unstarted:true});t.after(f.close);
 const read=global.fetch;
 global.fetch=async(url,options)=>{
   const path=new URL(url).pathname;
   if(path==='/rest/v1/inventory_balances'){
     assert.ok(new URL(url).searchParams.get('select').includes('reserved_quantity'));
     return Response.json([{material_id:f.parent.id,quantity:150,reserved_quantity:10}]);
   }
   if(path.endsWith('/query')){
     const data=await (await read(url,options)).json();
     data.results=data.results.slice(0,2);
     for(const r of data.results){
       r.properties['狀態'].select.name='待領料';
       r.properties['成品'].relation=[{id:f.source.productId}];
       r.properties['訂購數量'].number=100;
     }
     return Response.json(data);
   }
   if(path.endsWith('/pick_lists'))return Response.json([]);
   return read(url,options);
 };
 for(const path of ['/api/orders/readiness?production=1','/api/workstation/mes','/api/manager/today','/api/workstation/orders?view=floor']){
   const data=await f.call(path,'manager'),rows=data.rows||data.orders;
   assert.equal(rows.length,2,path);
   for(const r of rows){
     const pool=(r.materialCheck||r).stockConflict;
     assert.equal(pool?.length,1,path);
     assert.equal(pool[0].gap,60);assert.equal(pool[0].available,140);
   }
 }
 const limited=await f.call('/api/workstation/mes','viewer');
 assert.ok(limited.orders.every(o=>!o.stockConflict));
});
