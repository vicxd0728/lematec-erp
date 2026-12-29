// Local fixture only. No ERP, Notion or Supabase requests are forwarded.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const origin='https://lematec-erp.pages.dev',output=process.env.ERP_QA_OUTPUT;
const baseline=process.env.ERP_QA_BASELINE==='1';
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.QA_BROWSER_PATH});
 try{for(const width of [1440,390,820]){
  const c=await browser.newContext({viewport:{width,height:width===820?1080:900},isMobile:width<1000,hasTouch:width<1000,serviceWorkers:'block'});
  const errors=[];
  await c.route('**/*',route=>{
   const r=route.request(),u=new URL(r.url()),file=u.pathname==='/'?'index.html':u.pathname.slice(1);
   if(r.method()!=='GET')errors.push(r.method()+' '+u.pathname);
   if(r.method()==='GET'&&u.pathname==='/api/workstation/order-overdue'){
    const now=new Date().toISOString();
    return route.fulfill({headers:{'access-control-allow-origin':origin},json:{orders:[],readAt:now,days:[now.slice(0,10)]}});
   }
   if(r.method()==='GET'&&u.origin===origin&&fs.existsSync(file)&&fs.statSync(file).isFile())return route.fulfill({path:file});
   return route.abort();
  });
  const p=await c.newPage();p.setDefaultTimeout(4000);p.on('pageerror',e=>errors.push(e.message));
  await p.goto(origin);
  await p.addStyleTag({content:'*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;transition:none!important}'});
  const snap=async name=>{if(output){fs.mkdirSync(output,{recursive:true});await p.screenshot({animations:'disabled',path:path.join(output,(baseline?'before-':'')+name+'-'+width+'.png')});}};
  const perf=await p.evaluate(()=>{
    document.querySelector('#bootSplash')?.remove(); TOKEN='qa'; ROLE='warehouse';window._coreLoaded=true;
    document.querySelector('#loginScreen').style.display='none';document.querySelector('#app').style.display='block';
    const id=i=>'00000000-0000-4000-8000-'+String(i).padStart(12,'0');
    const samples=[-2,3,35,0,null];
    mats=Array.from({length:2058},(_,i)=>({id:id(i+1),notionId:id(i+1),source:'supabase',
      name:['調壓閥','進氣接頭','風管','接頭墊片','噴嘴'][i]||'測試備品 '+i,
      code:(i===2?'Z-':'Y-')+'QA-'+String(i).padStart(4,'0'),type:i===2?'成品':'零件',
      stock:i<samples.length?samples[i]:30,safe:i===3?0:5}));
    supabaseInventoryMats=mats;Object.assign(_supabaseInventoryState,{loaded:true,count:mats.length,ts:Date.now()});
    boms=Array.from({length:1616},(_,i)=>({parentId:id(3),childId:id(i+10),qty:1}));
    boms.push({parentId:id(8000),childId:id(2),qty:1});
    orders=Array.from({length:700},(_,i)=>({id:id(i+3000),no:i>=698?'QA-889':'TEST-'+i,customer:i===699?'測試甲':'測試乙',productId:mats[i].id,product:mats[i].code,status:'待領料',qty:10,created:todayStr(),orderType:'國內'}));
    picks=Array.from({length:700},(_,i)=>({id:id(i+5000),no:'PK-QA-'+i,orderId:orders[i].id,product:orders[i].product,status:i>=698?ORDER_RETURN_REQUEST_STATUS:'已領料',qty:10,date:todayStr(),items:[]})).reverse();
    picks[0].items=[{matId:mats[0].id,qty:8,pickedQty:3},{matId:mats[1].id,qty:5,pickedQty:0.0085}];
    picks.push({...picks[0],id:id(6000),no:'PK-MIX',status:'已領料／缺料'});
    window._PICK_DATE='0';window._picksLoaded=true;
    const times=[];for(let i=0;i<11;i++){const t=performance.now();renderPicking();times.push(performance.now()-t);}
    window.qaShow=tab=>{CURRENT_TAB=tab;document.getElementById('mainContent').innerHTML=tab==='inventory'?renderInventory():tab==='orders'?renderOrders():renderPicking();};
    // Suppress unrelated background loading on fixture navigation.
    loadTabData=async()=>{};switchTab('inventory');
    return times.sort((a,b)=>a-b)[5];
  });
  const info={width,medianPickMs:perf};
  await snap('inventory');
  if(!baseline){
   assert.ok(await p.locator('#inv_q').evaluate(e=>e.getBoundingClientRect().bottom<innerHeight));
   await p.locator('.inv-tools summary').click();
   await p.getByRole('button',{name:/匯入BOM/}).waitFor();
   await p.locator('.inv-tools summary').click();
   await p.locator('#inv_q').fill('接頭');
   await p.locator('.inv-stock-links button').first().click();
   assert.equal(await p.locator('#inv_q').inputValue(),'');
   assert.equal(await p.locator('#invResults .panel-title .badge').innerText(),'2');
   await p.locator('.inv-stock-links button').nth(1).click();
   assert.equal(await p.locator('#invResults .panel-title .badge').innerText(),'1');
   assert.match(await p.locator('#invResults').innerText(),/進氣接頭/);
   await p.locator('.inventory-filter-actions button').first().click();
   assert.equal(await p.evaluate(()=>document.querySelector('.inv-controls').scrollWidth<=document.querySelector('.inv-controls').clientWidth+2),true);
  }
  info.stock=await p.locator('.module-brief-actions').first().innerText();
  await p.locator('#inv_q').fill('接頭');
  await p.locator('#invQuickFilters:not([aria-busy="true"])').waitFor();
  info.quick=await p.locator('[data-contract=INVENTORY_SCAN_FILTERS_V1]').innerText();
  assert.equal(await p.evaluate(()=>document.activeElement.id),'inv_q');
  await p.locator('[data-contract=INVENTORY_SCAN_FILTERS_V1] button').filter({hasText:'作為子件'}).click();
  info.children=await p.locator('#invResults .panel-title .badge').innerText();
  await p.evaluate(()=>{window._pickingOverviewOpen=true;goToOrderPickingRows(orders[699].id)});
  info.status=await p.locator('#pickingStatusFilters').innerText();
  if(!baseline)assert.match(await p.locator('.picking-workflow-board').innerText(),/2 種實領料號/);
  await p.getByRole('button',{name:'只看待回料'}).click();
  info.returns=await p.locator('#pickingResults .badge').first().innerText();
  await snap('returns');
  await p.locator('#pickingResults [data-order-id]').first().click();
  if(!baseline)await p.locator('[data-source-scope]').evaluate(e=>e.scrollIntoView({block:'start',behavior:'instant'}));
  await snap('order');
  info.orders=await p.locator('[data-order-list-row]').count();
  console.log(JSON.stringify({...info,errors}));
  if(!baseline){
   assert.match(info.stock,/低庫存\s*1\b/);assert.match(info.quick,/作為子件\s*1\b/);assert.equal(info.children,'1');
   assert.match(info.status,/已領料\s*0\b/);assert.equal(info.returns,'1');assert.equal(info.orders,1);
   assert.match(await p.locator('[data-order-list-row]').innerText(),/測試甲/);
   await p.locator('[data-source-scope] button').click();
   await p.locator('[data-order-list-row]').nth(1).waitFor({state:'attached'});assert.equal(await p.locator('[data-order-list-row]').count(),2);
   await p.evaluate(()=>{window._PICK_Q='old';goToOrderPickingRows(orders[698].id)});
   assert.match(await p.locator('.picking-workflow-board').innerText(),/實領明細不完整/);
   await p.locator('#pickingResults [data-order-id]').first().click();
   assert.equal(await p.locator('[data-order-list-row]').count(),1);
   assert.match(await p.locator('[data-order-list-row]').innerText(),/測試乙/);
   await p.evaluate(()=>{orders.pop();orders.pop();orders.push({id:'other',no:'QA-889',status:'待領料'});renderTab('orders')});
   assert.equal(await p.locator('[data-order-list-row]').count(),0);
   assert.match(await p.locator('[data-source-scope]').innerText(),/未顯示原單/);
   await p.evaluate(()=>resetOrderListFilters());
   assert.equal(await p.locator('[data-source-scope]').count(),0);
   assert.equal(await p.locator('[data-order-list-row]').count(),50);
   assert.equal(await p.locator('[data-order-list-count]').innerText(),'699/699');
   await p.locator('.order-pager select').first().selectOption('14');
   assert.equal(await p.locator('[data-order-list-row]').count(),49);
   await p.locator('.order-pager select').first().selectOption('0');
   assert.equal(await p.locator('[data-order-list-row]').count(),699);
   await p.evaluate(()=>{mats=[];supabaseInventoryMats=[];Object.assign(_supabaseInventoryState,{loaded:false,error:'測試讀取失敗'});qaShow('inventory')});
   await p.getByText(/Supabase 讀取失敗：測試讀取失敗/).first().waitFor();
   assert.equal(await p.locator('.inv-stock-links button:disabled').count(),3);
   assert.doesNotMatch(await p.locator('#invResults').innerText(),/無符合條件/);
   assert.deepEqual(errors,[]);
  }
  await c.close();
 }}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
