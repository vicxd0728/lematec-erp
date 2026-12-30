const fs=require('node:fs'),assert=require('node:assert/strict'),{chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const {fixture}=require('./helpers/shipment_batches.cjs');
const html=fs.readFileSync('index.html','utf8');
function section(a,b){
 const i=html.indexOf(a),j=html.indexOf(b,i+1);assert.ok(i>=0&&j>i,a);return html.slice(i,j);
}
const styles=Array.from(html.split('</head>')[0].matchAll(/<style[^>]*>[\s\S]*?<\/style>/g),m=>m[0]).join('');
const code=section('function shipmentProgress(','function openEditStock(')+section('function openSharedModal(','function preflightBadge(')+
 section('const _orderIdentityLocks=', 'function openOrderDeleteBlockedModal(')+section('const ORDER_PICKING_INACTIVE_STATUSES=', 'function buildPickingReversalRows(')+
 section('function goToOrderPickingRows(','function orderReturnRequestActionFromPick(')+
 html.match(/^function escapeHtml\(s\).+$/m)[0]+html.match(/^function canonicalPageId\(value\).+$/m)[0];
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.QA_BROWSER_PATH});
 try{
 for(const [width,height] of [[1440,900],[390,844],[820,1180],[1180,820]]){
  const {id,productId,state,run}=await fixture(),errors=[],requests=[];
  const page=await browser.newPage({viewport:{width,height},hasTouch:width<1300});
  page.setDefaultTimeout(4000);page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
  const o={id,productId,status:'待出貨',qty:1920,shipments:[],no:'QA-SPLIT'};
  const source=`<!doctype html><html lang="zh-TW"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${styles}</head>
  <body><div id="modalBg" class="modal-bg"><div class="modal"><div id="modalInner"></div></div></div><script>
  const orders=[${JSON.stringify(o)}],ROLE='warehouse',TOKEN='qa',CURRENT_TAB='orders',PROXY='',erpWorkerHeaders=()=>({}),canCompleteShipmentRole=()=>true;
  const picks=[{orderId:orders[0].id,no:'PK-QA',product:'F-TEST',qty:1920,status:'待回料確認'},{orderId:'other',no:'PK-OTHER',status:'已領料'}];
  const logUserAction=()=>window.finalCount=(window.finalCount||0)+1;
  const denyViewOnlyAction=()=>false,isSfgProductionOrder=()=>false,isShopeeProductionOrder=()=>false,orderProductName=()=>'F-TEST',orderCustomerLabel=()=>'測試客戶';
  const todayStr=()=>'2026-01-01',showToast=s=>window.message=s,renderTab=()=>{},refreshAffectedData=async()=>{},scheduleDeferredTabRefresh=()=>{},switchTab=t=>window.tab=t,openModal=()=>openSharedModal();
  ${code}
  </script></body></html>`;
  await page.route('**/*',async r=>{
   const u=new URL(r.request().url());
   if(u.origin!=='https://erp.test')return r.abort();
   if(u.pathname==='/')return r.fulfill({body:source,contentType:'text/html'});
   requests.push(u.pathname);
   if(u.pathname==='/api/orders/stock-audit')return r.fulfill({status:409,json:{error:'領料顯示已扣料但缺正式憑證，請人工核對'}});
   if(u.pathname!=='/api/orders/ship-batch')return r.abort();
   const res=await run(r.request().postDataJSON(),'warehouse');
   return r.fulfill({status:res.status,json:await res.json()});
  });
  await page.goto('https://erp.test/');
  assert.deepEqual(errors,[]);
  const click=async s=>width<1300?page.tap(s):page.click(s);
  await page.evaluate(()=>performOrderIdentityReversal(orders[0].id,orders[0].no,'reverse_picking'));
  const alert=await page.innerText('#modalInner');
  assert.match(alert,/PK-QA/);assert.doesNotMatch(alert,/PK-OTHER|核對並續接/);
  await click('[data-return-details]');
  assert.equal(await page.evaluate(()=>window._PICK_FOCUS_ORDER),id.replaceAll('-',''));
  assert.deepEqual(requests,['/api/orders/stock-audit']);
  await page.evaluate(()=>openShipOrderModal(orders[0].id));
  await page.fill('#shipQty','1921');assert.ok(await page.isDisabled('button[type=submit]'));
  await page.fill('#shipQty','800');assert.match(await page.innerText('#shipFeedback'),/1120/);
  await page.fill('#shipNote',width===1440?'<img src=test>':'第一批');
  await page.waitForTimeout(350);
  assert.ok(await page.evaluate(()=>document.querySelector('.modal').scrollWidth<=document.querySelector('.modal').clientWidth+1));
  if(process.env.SHIP_QA_DIR)await page.screenshot({path:process.env.SHIP_QA_DIR+'/split-'+width+'.png'});
  state.lost=true;
  await click('#shipBatch [type=submit]');await page.waitForSelector('text=核對同一批');
  await page.reload();
  await page.evaluate(()=>openShipOrderModal(orders[0].id));
  assert.equal(await page.inputValue('#shipQty'),'800');
  assert.equal(await page.innerText('#shipBatch [type=submit]'),'核對同一批');
  await click('#shipBatch [type=submit]');await page.waitForFunction(()=>orders[0].shipments.length===1);
  const data=state.page.properties;
  await page.evaluate(props=>{orders[0].shipments=readShipmentRows(props);openShipOrderModal(orders[0].id)},data);
  assert.equal(await page.locator('#modalInner img').count(),0);
  assert.match(await page.innerText('summary'),/查看出貨紀錄（1 批）/);
  assert.match(await page.evaluate(()=>shipmentHistory(orders[0])),/已出 800 · 剩 1120/);
  await click('summary');
  if(process.env.SHIP_QA_DIR)await page.screenshot({path:process.env.SHIP_QA_DIR+'/remaining-'+width+'.png'});
  await click('#shipAll');assert.equal(await page.inputValue('#shipQty'),'1120');
  await click('#shipBatch [type=submit]');await page.waitForFunction(()=>orders[0].status==='已完成');
  assert.equal(state.writes,2);assert.equal(state.page.properties.訂購數量.number,1920);assert.deepEqual(errors,[]);
  assert.equal(await page.evaluate(()=>window.finalCount),1);
  console.log(width,height,'OK, missing receipt read only, partial, retry, final',state.writes);
  await page.close();
 }
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
