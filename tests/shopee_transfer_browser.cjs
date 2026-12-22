// Real ERP modal -> transfer Worker -> batch handler. No live Notion, Supabase or network.
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const fs=require('node:fs'),assert=require('node:assert/strict'),vm=require('node:vm');
const worker=fs.readFileSync('cloudflare-worker-green-wave-c22f-FULL-UPDATED.js','utf8');
const oid='11111111-1111-8111-8111-111111111111';
const src={id:'raw',sku:'F-DTC-16-43cm',notion_page_id:'22222222-2222-8222-8222-222222222222'};
const dst={id:'destination',sku:'S-F-DTC-16-43CM',notion_page_id:'33333333-3333-8333-8333-333333333333'};
function fixture(){
 const balances={raw:96,destination:0},ledger=[];
 const ctx=vm.createContext({Request,Response,BOARD_DB:{orders:'orders'},erpBearerToken:()=>'',taipeiISOString:()=>'',
  fetch:async url=>{
   assert.equal(url,'https://api.notion.com/v1/pages/'+oid);
   return Response.json({object:'page',parent:{database_id:'orders'},properties:{
    '訂單類型':{select:{name:'蝦皮'}},'狀態':{select:{name:'待排程'}},'訂購數量':{number:50},
    '成品':{relation:[{id:dst.notion_page_id}]},'訂單號':{title:[{plain_text:'QA-TRANSFER'}]}}});
  },
  getSupabaseInventoryContext:async()=>({organization:{id:'org'},warehouse:{id:'wh'}}),
  supabaseSingle:async(_,url)=>[src,dst].find(m=>url.includes('notion_page_id=eq.'+m.notion_page_id)),
  getSupabaseBalance:async(_,org,wh,id)=>({quantity:balances[id]}),
  supabaseFetch:async(_,url,opts)=>{
   if(url.includes('/materials?')&&url.includes('sku=ilike.F-DTC-16-43CM'))return [src];
   if(url.includes('/pick_lists?'))return [];
   if(url.includes('/inventory_transactions?'))return ledger.map(x=>({...x,quantity_delta:x.delta}));
   assert.equal(url,'/rest/v1/rpc/apply_inventory_batch');
   const rpc=JSON.parse(opts.body);
   assert.equal(rpc.p_idempotency_key,'shopee_transfer:'+oid);
   assert.equal(rpc.p_source_id,oid);
   assert.deepEqual(rpc.p_items.map(m=>[m.material_id,m.delta]),[['raw',-50],['destination',50]]);
   const duplicate=!!ledger.length;
   if(!duplicate)for(const item of rpc.p_items){
     const before=balances[item.material_id];
     balances[item.material_id]+=item.delta;
     ledger.push({...item,before_stock:before,after_stock:balances[item.material_id]});
   }
   return {items:ledger,duplicate};
  },
  respOK:(_,data)=>Response.json(data),resp400:(_,error)=>Response.json({error},{status:400}),
  resp500:(_,error)=>Response.json({error},{status:500})
 });
 for(const [start,end] of [['function cleanText(','function normalizeMaterialType('],
  ['async function resolveSupabaseMaterial(','async function getSupabaseBalance('],
  ['async function erpInventoryBatchAdjust(','function canonicalNotionId('],
  ['async function erpShopeeTransfer(','async function erpAssemblyComplete(']]){
   const i=worker.indexOf(start);
   vm.runInContext(worker.slice(i,worker.indexOf(end,i)),ctx);
 }
 vm.runInContext(worker.match(/function canonicalNotionId\([^]*?\n}/)[0],ctx);
 return {balances,ledger,handle:req=>ctx.erpShopeeTransfer(req,{},{} )};
}
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.QA_BROWSER_PATH});
 const origin='https://lematec-erp.pages.dev';
 try{for(const width of [390,820,1440]){
  const c=await browser.newContext({viewport:{width,height:900},isMobile:width<1000,hasTouch:width<1000,serviceWorkers:'block'});
  const f=fixture(),errors=[];
  let calls=0;
  await c.route('**/*',async route=>{
   const q=route.request(),u=new URL(q.url());
   if(u.pathname==='/api/shopee/transfer'&&q.method()==='POST'){
    const res=await f.handle(new Request(q.url(),{method:'POST',body:q.postData()}));
    const data=await res.text();
    if(!res.ok)errors.push(data);
    // First receipt lost after acceptance. A fresh preview must recover on the same order.
    if(++calls===1)return route.abort();
    return route.fulfill({status:res.status,headers:{'access-control-allow-origin':origin,'content-type':'application/json'},body:data});
   }
   if(q.method()!=='GET'){errors.push(q.method()+' '+u.pathname);return route.abort();}
   const file=u.pathname==='/'?'index.html':u.pathname.slice(1);
   if(u.origin===origin&&fs.existsSync(file)&&fs.statSync(file).isFile())return route.fulfill({path:file});
   return route.abort();
  });
  const p=await c.newPage();p.on('pageerror',e=>errors.push(e.message));
  await p.goto(origin);
  await p.evaluate(({oid,src,dst})=>{
   TOKEN='ntn_fixture';ROLE='sales';window.qaLogs=[];window.messages=[];
   document.querySelector('#loginScreen').style.display='none';
   document.querySelector('#app').style.display='block';
   mats=[src,dst].map((m,i)=>({id:m.notion_page_id,name:m.sku,code:m.sku,stock:i?0:96}));
   orders=[{id:oid,no:'QA-TRANSFER',qty:50,status:'待排程',orderType:'蝦皮',productId:dst.notion_page_id}];
   picks=[];showToast=msg=>messages.push(msg);
   logStockChangeQuietly=async()=>qaLogs.push('log');
   updatePage=async(id,fields)=>{qaLogs.push([id,fields]);return {object:'page',id};};
   refreshAffectedData=async()=>{};
  },{oid,src,dst});
  const checks=await p.evaluate(()=>{
   const mixed='f-Dtc-16-43CM';
   const previousLogs=stockLogs;
   stockLogs=[{matCode:mixed,qty:50},{matCode:'F-DTC-1643CM',qty:51}];
   const logs=inventoryRecordLogs(mats[0]).map(x=>x.qty);
   stockLogs=previousLogs;
   const lookup=findMaterialByReference(mixed);
   const supply=supplySkuMatches(mixed);
   const wrong=supplySkuMatches('F-DTC-1643CM');
   mats.push({...mats[0],id:'conflict',code:mixed});
   const blocked=!findMaterialByReference(mixed)&&supplyOrderCandidates(mixed).length===0;
   mats.pop();
   return {logs,match:lookup===mats[0]&&supply.length===1&&supply[0]===lookup,wrong:wrong.length,blocked};
  });
  assert.deepEqual(checks,{logs:[50],match:true,wrong:0,blocked:true});
  for(let i=0;i<2;i++){
   await p.evaluate(id=>openPickModal(id),oid);
   const modal=p.locator('#modalInner');
   assert.match(await modal.innerText(),/96.*46/);
   const confirm=modal.getByRole('button',{name:'確認轉入蝦皮庫存'});
   await (width<1000?confirm.tap():confirm.click());
   await p.waitForFunction(()=>!_orderPickLocks.size);
   assert.deepEqual(errors,[]);
   assert.deepEqual(f.balances,{raw:46,destination:50});
   assert.equal(f.ledger.length,2);
   if(!i){
    assert.equal(await p.evaluate(()=>orders[0].status),'待排程');
    await p.waitForFunction(()=>!_inventoryAdjustLocks.size);
   }
  }
  assert.equal(calls,2);
  assert.deepEqual(await p.evaluate(()=>[orders[0].status,mats.map(m=>m.stock),qaLogs.at(-1)]),
    ['已完成',[46,50],[oid,{'狀態':{select:{name:'已完成'}}}]]);
  console.log(width,'PASS transfer 96/0 -> 46/50, lost receipt recovered, no additional movement');
  await c.close();
 }}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
