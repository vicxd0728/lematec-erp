const buyerD='a59f6b9a-8024-42c7-abbe-90a638624b9c',buyerF='077aa635-d695-4203-99c3-2b2aa78d91f8';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const assert=require('node:assert/strict');
const {test}=require('node:test');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
const start=html.indexOf('function productCandidates(q=');
const end=html.indexOf('function onProductSelectChange(){',start);
assert(start>=0&&end>start);

function setup(){
  const fields=Object.fromEntries(['productSearchMsg','productSearchResults','m_product','m_product_search']
    .map(id=>[id,{value:'',innerHTML:'',style:{}}]));
  const mats=[
    {id:'part',code:'Y-FLT-D-07',name:'Y-FLT-D-07',type:'零件',stock:986.86},
    {id:'part-1',code:'Y-FLT-D-07-1',name:'Y-FLT-D-07-1',type:'零件',stock:5000},
    {id:'finished',code:'Z-FLT-E-02',name:'Z-FLT-E-02',type:'成品',stock:5},
  ];
  const ctx=vm.createContext({mats,window:{},document:{getElementById:id=>fields[id]||null},
    normalizeSku:x=>String(x||'').trim().toUpperCase(),
    materialReferenceKeys:m=>new Set([String(m.code||'').toUpperCase(),String(m.name||'').toUpperCase()]),
    escapeHtml:x=>String(x)});
  vm.runInContext(html.slice(start,end),ctx);
  return {ctx,fields,mats};
}

test('foreign and domestic order selector includes stocked parts alongside finished goods',()=>{
  const {ctx}=setup();
  assert.equal(ctx.productCandidates('Y-FLT-D-07')[0].id,'part');
  assert.equal(ctx.productCandidates('Z-FLT-E-02')[0].id,'finished');
});

test('exact part SKU binds the existing material ID without requiring a second click',()=>{
  const {ctx,fields}=setup();
  ctx.filterProductList('Y-FLT-D-07');
  assert.equal(fields.m_product.value,'part');
  assert.equal(fields.m_product_search.value,'Y-FLT-D-07');
  assert.match(fields.productSearchMsg.innerHTML,/已選擇/);
  ctx.filterProductList('Y-FLT-D-07-');
  assert.equal(fields.m_product.value,'');
  assert.match(fields.productSearchResults.innerHTML,/Y-FLT-D-07-1/);
});

for(const domestic of [false,true]){
  test(`${domestic?'domestic':'foreign'} order creation relates the existing part and does not create a material`,async()=>{
    const {ctx,fields,mats}=setup();
    const writes=[];
    Object.assign(fields,{
      m_dom_cust:{value:buyerD,options:[],selectedIndex:0},m_dom_manual:{value:''},
      m_cust:{value:buyerF},m_newcust_name:{value:''},m_code:{value:''},
      m_qty:{value:'2'},m_unit_price:{value:'3.5'},m_currency:{value:'USD'},m_order_date:{value:'2026-09-12'},m_date:{value:'2026-10-10'},
      m_note:{value:''},m_order_no:{value:'ORDER-PART-QA'},piMultiList:{dataset:{}},
    });
    ctx.customers=[{type:'domestic',id:buyerD,code:'K0001',name:'Customer'},{type:'overseas',id:buyerF,code:'2602QA001',name:'QA'}];
    ctx.DB={orders:'orders'};
    ctx.ROLE='sales';
    ctx.getSelectedPIItems=()=>[];
    ctx.parseMoneyNumber=Number;
    ctx.closeModal=()=>{};
    const messages=[];
    ctx.showToast=message=>messages.push(message);
    ctx.notionAPI=async(method,endpoint,payload)=>{writes.push({method,endpoint,payload});return {id:'order'};};
    ctx.ensureOrderProduct=()=>{throw Error('existing SKU must not create a material');};
    ctx.syncToDomesticTrade115=async()=>{throw Error('legacy order mirror must not run');};
    ctx.logUserAction=()=>{};
    ctx.refreshAffectedData=async()=>{};
    ctx.console={error:()=>{}};
    vm.runInContext(html.slice(html.indexOf('async function submitNormalOrder('),html.indexOf('async function submitSFGOrder(')),ctx);
    ctx.filterProductList('Y-FLT-D-07');
    await ctx.submitNormalOrder(domestic);
    assert.equal(writes.length,1);
    assert.equal(writes[0].endpoint,'pages');
    assert.equal(writes[0].payload.properties['成品'].relation[0].id,mats[0].id);
    assert.equal(writes[0].payload.properties['訂購數量'].number,2);
    assert.equal(writes[0].payload.properties['訂單類型'].select.name,domestic?'國內':'國外');
    assert.match(messages.at(-1),/建立 1\/1 筆訂單/);
    assert.doesNotMatch(messages.at(-1),/115年貿易商|失敗/);
  });
}

function setupOrderFailure({writeResult,refreshError}={}){
  const {ctx,fields}=setup();
  Object.assign(fields,{
    m_dom_cust:{value:buyerD,options:[],selectedIndex:0},m_dom_manual:{value:''},
    m_cust:{value:buyerF},m_newcust_name:{value:''},m_code:{value:''},
    m_qty:{value:'2'},m_unit_price:{value:'3.5'},m_currency:{value:'USD'},m_order_date:{value:'2026-09-12'},m_date:{value:'2026-10-10'},
    m_note:{value:''},m_order_no:{value:'ORDER-PART-QA'},piMultiList:{dataset:{}},
  });
  ctx.customers=[{type:'domestic',id:buyerD,code:'K0001',name:'Customer'},{type:'overseas',id:buyerF,code:'2602QA001',name:'QA'}];
  ctx.DB={orders:'orders'};
  ctx.ROLE='sales';
  ctx.getSelectedPIItems=()=>[];
  ctx.parseMoneyNumber=Number;
  ctx.closeModal=()=>{};
  const messages=[];
  ctx.showToast=message=>messages.push(message);
  ctx.notionAPI=async()=>writeResult;
  ctx.ensureOrderProduct=()=>{throw Error('existing SKU must not create a material');};
  ctx.logUserAction=()=>{};
  let refreshes=0;
  ctx.refreshAffectedData=async()=>{refreshes++;if(refreshError)throw refreshError;};
  ctx.console={error:()=>{}};
  vm.runInContext(html.slice(html.indexOf('async function submitNormalOrder('),html.indexOf('async function submitSFGOrder(')),ctx);
  ctx.filterProductList('Y-FLT-D-07');
  return {ctx,fields,messages,refreshCount:()=>refreshes};
}

test('Notion error result is a failed order, not a success',async()=>{
  const {ctx,messages,refreshCount}=setupOrderFailure({writeResult:{object:'error',message:'permission denied'}});
  await ctx.submitNormalOrder(true);
  assert.match(messages.at(-1),/建立 0\/1 筆訂單/);
  assert.match(messages.at(-1),/permission denied/);
  assert.equal(refreshCount(),0);
});

test('refresh failure after accepted order does not report creation failure',async()=>{
  const {ctx,messages,refreshCount}=setupOrderFailure({writeResult:{id:'accepted-order'},refreshError:Error('query timeout')});
  await ctx.submitNormalOrder(true);
  assert.equal(refreshCount(),1);
  assert.match(messages.at(-1),/建立 1\/1 筆訂單/);
 assert.match(messages.at(-1),/訂單已建立，但列表更新失敗/);
});

test('uncertain PI line stops later writes and blocks repeat submission',async()=>{
  const {ctx,fields,messages}=setupOrderFailure({writeResult:{id:'accepted'}});
  fields.normalOrderCreateStatus={style:{display:'none'},textContent:''};
  fields.m_product.value=fields.m_product_search.value='';
  ctx.getSelectedPIItems=()=>ctx.mats.map(m=>({model:m.code,matId:m.id,qty:1,unitPriceRaw:'2'}));
  let writes=0;
  ctx.notionAPI=async()=>{writes++;if(writes===2)throw Error('timeout');return {id:'accepted'};};
  await ctx.submitNormalOrder(false);
  assert.equal(writes,2);
  assert.equal(ctx.window._normalOrderCreateBlocked,true);
  assert.match(fields.normalOrderCreateStatus.textContent,/後續 1 筆未送出/);
  await ctx.submitNormalOrder(false);
  assert.equal(writes,2);
  assert.match(messages.at(-1),/避免重複建單/);
});

test('missing PI SKU blocks every row before sending',async()=>{
  const {ctx,fields}=setupOrderFailure({writeResult:{id:'accepted'}});
  fields.normalOrderCreateStatus={style:{display:'none'},textContent:''};
  fields.m_product.value=fields.m_product_search.value='';
  fields.salePriceNotice={};
  ctx.getSelectedPIItems=()=>[{model:'MISSING',qty:1},{model:'Y-FLT-D-07',matId:'part',qty:2}];
  let writes=0;
  ctx.notionAPI=async()=>{writes++;return {id:'accepted'};};
  await ctx.submitNormalOrder(false);
  assert.equal(writes,0);
  assert.ok(!ctx.window._normalOrderCreateBlocked);
  assert.match(fields.salePriceNotice.textContent,/MISSING/);
});

test('invalid manual order quantity is rejected before writing',async()=>{
  const {ctx,fields,messages,refreshCount}=setupOrderFailure({writeResult:{id:'should-not-be-created'}});
  fields.m_qty.value='0';
  await ctx.submitNormalOrder(true);
  assert.match(messages.at(-1),/訂購數量請輸入大於 0 的整數/);
  assert.equal(refreshCount(),0);
});

test('PI quantity zero stays zero so validation can reject it',async()=>{
  const {ctx,fields,messages}=setupOrderFailure({writeResult:{id:'should-not-be-created'}});
  fields.piMultiList.dataset.items=Buffer.from(encodeURIComponent(JSON.stringify([{model:'Y-FLT-D-07',qty:5,matId:'part'}])),'binary').toString('base64');
  fields.qty_0={value:'0'};
  fields.chk_0={checked:true};
  ctx.atob=value=>Buffer.from(value,'base64').toString('binary');
  ctx.decodeURIComponent=decodeURIComponent;
  vm.runInContext(html.slice(html.indexOf('function getSelectedPIItems(){'),html.indexOf('async function ensureOrderProduct(')),ctx);
  assert.equal(ctx.getSelectedPIItems()[0].qty,0);
  await ctx.submitNormalOrder(false);
  assert.match(messages.at(-1),/PI 品項數量請輸入大於 0 的整數/);
});

test('domestic customer master still loads when legacy trade database fails',async()=>{
  const ctx=vm.createContext({
    DB:{custMaster:'overseas',custDomestic:'domestic',domesticTrade:'legacy'},
    customers:[],
    dbQueryAll:async id=>{
      if(id==='legacy')throw Error('legacy unavailable');
      if(id==='domestic')return [{id:'formal-1',properties:{'客戶名稱':{},'客戶編號':{}}}];
      return [];
    },
    getTitle:()=> '正式國內客戶',getRichText:()=> 'D001',
    markLoaded:()=>{},console:{warn:()=>{}},
  });
  vm.runInContext(html.slice(html.indexOf('async function loadCustomersOnly()'),html.indexOf('async function loadLeavesOnly()')),ctx);
  await ctx.loadCustomersOnly();
  assert.equal(ctx.customers.length,1);
  assert.equal(ctx.customers[0].id,'formal-1');
  assert.equal(ctx.customers[0].source,'custDomestic');
});

test('order-created new material starts with zero stock',async()=>{
  const writes=[];
  const ctx=vm.createContext({
    DB:{materials:'materials'},mats:[],
    findMaterialByReference:()=>null,
    createPage:async(db,props)=>{writes.push({db,props});return {id:'new-material'};},
    showToast:()=>{},
  });
  vm.runInContext(html.slice(html.indexOf('async function ensureOrderProduct('),html.indexOf('function showMultiItems(')),ctx);
  const mat=await ctx.ensureOrderProduct('NEW-SKU');
  assert.equal(writes.length,1);
  assert.equal(writes[0].props['目前庫存'].number,0);
  assert.equal(mat.stock,0);
});

test('manual SKU creation does not treat order quantity as inbound stock',async()=>{
  const args=[];
  const fields={m_product_search:{value:'NEW-SKU'},m_qty:{value:'100'}};
  const ctx=vm.createContext({
    document:{getElementById:id=>fields[id]||null},
    ensureOrderProduct:async(...values)=>{args.push(values);return {id:'new-material',code:'NEW-SKU'};},
    filterProductList:()=>{},selectProduct:()=>{},showToast:()=>{},
  });
  vm.runInContext(html.slice(html.indexOf('async function createProductFromInput('),html.indexOf('async function fetchPIFromNotion(')),ctx);
  await ctx.createProductFromInput();
  assert.equal(args.length,1);
  assert.equal(args[0].length,1);
});

for(const domestic of [true,false])test(`${domestic?'domestic':'foreign'} manual order can collect two different SKUs with editable quantities and separate prices`,async()=>{
  const {ctx,fields}=setupOrderFailure({writeResult:{id:'accepted'}});
  const writes=[];
  fields.normalOrderItems={style:{},innerHTML:''};
  ctx.parseMoneyNumber=Number;
  ctx.notionAPI=async(method,endpoint,payload)=>{writes.push(payload);return {id:'accepted-'+writes.length};};
  ctx.ensureDatabaseNumberProperty=async()=>{};
  vm.runInContext(html.slice(html.indexOf('function renderItems(){'),html.indexOf('function productCandidates(q=')),ctx);
  fields.m_qty.value='2';
  ctx.addNormalOrderItem();
  ctx.filterProductList('Z-FLT-E-02');
  fields.m_unit_price.value='4';
  fields.m_qty.value='5';
  fields.m_unit_price.value='7.50';
  ctx.addNormalOrderItem();
  assert.equal(ctx.window._normalOrderItems.length,2);
  assert.equal(fields.m_product_search.value,'');
  assert.match(fields.normalOrderItems.innerHTML,/Y-FLT-D-07/);
  assert.match(fields.normalOrderItems.innerHTML,/Z-FLT-E-02/);
  ctx.updateNormalOrderItem(1,'qty','4');
  await ctx.submitNormalOrder(domestic);
  assert.equal(writes.length,2);
  for(const {properties:p} of writes){
    assert.equal(p['下單日期'].date.start,'2026-09-12');
    assert.equal(p['客戶編號'].rich_text[0].text.content,domestic?'K0001':'2602QA001');
    assert.equal(p['客戶主檔ID'].rich_text[0].text.content,domestic?buyerD:buyerF);
  }
  assert.deepEqual(writes.map(w=>w.properties['訂單號'].title[0].text.content),['ORDER-PART-QA','ORDER-PART-QA']);
  assert.deepEqual(writes.map(w=>w.properties['成品'].relation[0].id),[ctx.mats[0].id,ctx.mats[2].id]);
  assert.deepEqual(writes.map(w=>w.properties['訂購數量'].number),[2,4]);
  assert.equal(writes[0].properties['產品單價'].number,3.5);
  assert.equal(writes[1].properties['產品單價'].number,7.5);
});

test('manual multi-item order stops on uncertain second write and cannot replay the first',async()=>{
  const {ctx,fields,messages}=setupOrderFailure({writeResult:{id:'accepted'}});
  fields.normalOrderItems={style:{},innerHTML:''};
  fields.normalOrderCreateStatus={style:{display:'none'},textContent:''};
  ctx.parseMoneyNumber=Number;
  vm.runInContext(html.slice(html.indexOf('function renderItems(){'),html.indexOf('function productCandidates(q=')),ctx);
  ctx.addNormalOrderItem();
  ctx.filterProductList('Z-FLT-E-02');
  fields.m_unit_price.value='4';
  ctx.addNormalOrderItem();
  let writes=0;
  ctx.notionAPI=async()=>{writes++;if(writes===2)throw Error('network timeout');return {id:'accepted'};};
  await ctx.submitNormalOrder(true);
  assert.equal(writes,2);
  assert.equal(ctx.window._normalOrderCreateBlocked,true);
  assert.match(fields.normalOrderCreateStatus.textContent,/已確認建立 1\/2 筆/);
  await ctx.submitNormalOrder(true);
  assert.equal(writes,2);
  assert.match(messages.at(-1),/避免重複建單/);
});

test('domestic selector collapses spacing-only duplicate labels and keeps distinct customer codes',()=>{
  const select={value:'',innerHTML:''};
  const ctx=vm.createContext({
    document:{getElementById:id=>id==='m_dom_cust'?select:null},
    customers:[
      {id:'formal',name:'大壬',code:'E0413',type:'domestic',source:'custDomestic'},
      {id:'legacy',name:'大壬(E0413)',code:'',type:'domestic',source:'domesticTrade'},
      {id:'other-code',name:'大壬',code:'E0414',type:'domestic',source:'custDomestic'},
    ],
    escapeHtml:x=>String(x),
  });
  vm.runInContext(html.slice(html.indexOf('function initDomesticList(){'),html.indexOf('function filterSfgList(')),ctx);
  ctx.initDomesticList();
  assert.match(select.innerHTML,/value="formal"/);
  assert.doesNotMatch(select.innerHTML,/value="legacy"/);
  assert.match(select.innerHTML,/value="other-code"/);
});

test('date, placeholder, unverified and ambiguous master are rejected before write',async()=>{
  const {ctx,fields,messages}=setupOrderFailure();
  let writes=0;ctx.notionAPI=ctx.ensureOrderProduct=async()=>{writes++;};
  fields.m_dom_cust={value:'',selectedIndex:0,options:[{text:'— 選擇國內客戶 —'}]};
  await ctx.submitNormalOrder(true);assert.match(messages.at(-1),/選擇客戶/);
  for(const date of ['','2026-02-29']){
    fields.m_order_date.value=date;
    await ctx.submitNormalOrder(false);assert.match(messages.at(-1),/下單日期/);
  }
  fields.m_order_date.value='2026-09-12';
  ctx.customers[1].temp=true;
  await ctx.submitNormalOrder(false);assert.match(messages.at(-1),/主檔/);
  ctx.customers[1].temp=false;
  ctx.customers.push({...ctx.customers[1],id:buyerD});
  await ctx.submitNormalOrder(false);assert.match(messages.at(-1),/主檔/);
  assert.equal(writes,0);
});
test('PI does not guess a partial, provisional or duplicate customer',()=>{
  const ctx=vm.createContext({customers:[{id:buyerF,type:'overseas',code:'2602QA001'}]});
  vm.runInContext(html.slice(html.indexOf('function findPICustomer('),html.indexOf('async function ensurePICustomer(')),ctx);
  assert.equal(ctx.findPICustomer(['2602QA']),null);
  assert.equal(ctx.findPICustomer(['2602QA001']).id,buyerF);
  ctx.customers.push({...ctx.customers[0],id:buyerD});
  assert.equal(ctx.findPICustomer(['2602QA001']),null);
});

test('a pre-write rejection lets the operator correct the same draft, without an uncertain receipt',async()=>{
 const {ctx,fields,messages}=setupOrderFailure();
 const states=[];let writes=0;
 ctx.window.erpActionReceipts={start:()=>String(writes+1),mark:(k,s)=>states.push(k+s),dismiss:k=>states.push(k+'dismissed')};
 ctx.notionAPI=async()=>++writes===1?{object:'error',code:'order_rejected_before_write',message:'主檔待核'}:{id:'ok'};
 await ctx.submitNormalOrder(false);
 assert.match(messages.at(-1),/主檔待核/);
 assert.doesNotMatch(messages.at(-1),/結果未確認/);
 assert.ok(!ctx.window._normalOrderCreateBlocked);
 await ctx.submitNormalOrder(false);
 assert.equal(writes,2);assert.deepEqual(states,['1dismissed','2accepted']);
});
test('PI requires a single explicit customer code, never derives one from a PI number',async()=>{
 let selected='stale';
 const ctx=vm.createContext({customers:[{id:buyerF,type:'overseas',code:'2602QA001'}],
   showToast:()=>{},clearCustSelect:()=>selected=null,selectCust:id=>selected=id});
 vm.runInContext(html.slice(html.indexOf('function findPICustomer('),html.indexOf('function getSelectedPIItems(')),ctx);
 for(const explicitBuyerCodes of [undefined,[],['2602QA001','unconfirmed']]){
   await ctx.ensurePICustomer({explicitBuyerCodes,customerCodes:['2602QA001']});
   assert.equal(selected,null);
 }
 await ctx.ensurePICustomer({explicitBuyerCodes:['2602QA001']});assert.equal(selected,buyerF);
});

test('only explicit pending domestic orders may keep a manual label without a master',async()=>{
 const {ctx,fields,messages}=setupOrderFailure();
 const calls=[];ctx.notionAPI=async(...args)=>{calls.push(args);return {id:'ok'};};
 fields.m_dom_cust.value='';fields.m_dom_manual.value='QA (A0001)';
 await ctx.submitNormalOrder(true);assert.equal(calls.length,0);
 fields.m_dom_pending={checked:true};fields.m_dom_manual.value='— 選擇國內客戶 —';
 await ctx.submitNormalOrder(true);assert.equal(calls.length,0);
 fields.m_dom_manual.value='QA (A0001)';
 await ctx.submitNormalOrder(true);assert.equal(calls.length,1);
 const p=calls[0][2].properties;
 assert.equal(calls[0][3],'domestic_customer_pending');
 assert.equal(p['客戶主檔ID'],undefined);assert.equal(p['客戶編號'],undefined);
 assert.equal(p['客戶名稱'].select.name,'QA (A0001)');assert.equal(p['下單日期'].date.start,'2026-09-12');
 assert.match(messages.at(-1),/待核/);
});

test('PI preserves a corrected date on the same order and defaults a different order to Taiwan today',async()=>{
 const day={dataset:{},value:''},number={value:''};
 const ctx=vm.createContext({
  document:{getElementById:id=>({m_order_date:day,m_order_no:number})[id]},
  extractPIResult:(_,orderNo)=>({items:[{model:'QA'}],orderNo,piDate:'2025-01-01'}),
  todayStr:()=>'2026-12-31',ensurePICustomer:async()=>null,
  findMaterialByReference:()=>null,showMultiItems:()=>{}
 });
 vm.runInContext(html.slice(html.indexOf('async function parsePIRows('),html.indexOf('function onPIFile(')),ctx);
 await ctx.parsePIRows([],'A');
 assert.equal(day.value,'2026-12-31');
 day.value='2026-11-15';day.dataset.manual='1';
 await ctx.parsePIRows([],'A');
 assert.equal(day.value,'2026-11-15');
 await ctx.parsePIRows([],'B');
 assert.equal(day.value,'2026-12-31');assert.equal(day.dataset.manual,undefined);
});
