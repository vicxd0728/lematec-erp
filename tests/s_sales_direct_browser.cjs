// Local ERP UI with synthetic materials and an offline warehouse boundary.
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH);
const path=require('node:path'), assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch(process.env.QA_BROWSER_PATH?{executablePath:process.env.QA_BROWSER_PATH}:{channel:'chrome'});
 try{
 for(const [width,height] of [[1366,768],[390,844],[820,1180],[1024,768]]){
  const page=await browser.newPage({viewport:{width,height},serviceWorkers:'block'});
  page.setDefaultTimeout(5000);
  await page.route('**/*',route=>{
   const u=new URL(route.request().url());
   if(u.host==='erp.invalid'&&(u.pathname==='/'||/^\/erp-[a-z-]+\.js$/.test(u.pathname)))
    return route.fulfill({path:path.join(__dirname,'..',u.pathname==='/'?'index.html':u.pathname.slice(1))});
   return route.abort();
  });
  for(const type of ['國內','國外']){
   await page.goto('https://erp.invalid/');
   await page.evaluate(type=>{
    TOKEN='fixture';ROLE='warehouse';CURRENT_TAB='orders';
    document.querySelector('#loginScreen').style.display='none';
    document.querySelector('#app').style.display='block';
    mats=['S-KIT','S-P1','S-P2'].map((code,i)=>({id:'p'+i,code,name:code,type:'蝦皮用',stock:i?100:0}));
    orders=[{id:'order',no:'QA-S-01',productId:'p0',product:'S-KIT',orderType:type,status:'待領料',qty:3}];
    picks=[];boms=[{parentId:'p0',childId:'p1',qty:2},{parentId:'p0',childId:'p2',qty:1}];
    _bomDataReady=true;_bomDataSource='supabase';
    window.charges=[];window.actions=[];window.messages=[];
    showToast=msg=>window.messages.push(msg);
    pickingWorkerRequest=async(path,req)=>{
     window.actions.push(req.body.type||'create');
     if(req.body.type==='mark-issued')return {erpStatus:'待出貨'};
     return {row:{id:'pick',items:req.body.items.map(i=>({matId:i.material_notion_page_id,pickedQty:0,notionId:'n-'+i.material_notion_page_id}))}};
    };
    mapSupabasePick=r=>({...r,no:'P1',supabaseId:r.id,notionId:'pn'});
    ensurePickingNotionMirror=loadPicks=updateSupabasePickingStatus=logStockChange=logUserAction=refreshAffectedData=loadPickShortageFollowups=async()=>{};
    updateWorkflowPageAfterInventory=async()=>({pending:false});
    applyInventoryBatchAndMirror=async(items,opts)=>{
      window.charges.push([items,opts.sourceId]);
      return {items:items.map(i=>({pageId:i.pageId,before:100,after:100+i.delta}))};
    };
    openPickModal('order');
   },type);
   const confirm=page.getByRole('button',{name:'確認領料並轉待出貨'});
   await page.locator('#bootSplash').waitFor({state:'hidden'});
   await confirm.click({trial:true});
   await confirm.scrollIntoViewIfNeeded();
   const rect=await confirm.boundingBox();assert(rect.x>=0&&rect.x+rect.width<=width+1);
   if(process.env.QA_SHOTS&&type==='國內')await page.screenshot({path:path.join(process.env.QA_SHOTS,width+'-direct.png')});
   await confirm.click();
   await page.waitForFunction(()=>orders[0].status==='待出貨').catch(async e=>{throw Error(JSON.stringify(await page.evaluate(()=>window.messages))+e.message)});
   await page.evaluate(()=>doPick('order'));
   const result=await page.evaluate(()=>({actions:window.actions,charges:window.charges}));
   assert.deepEqual(result.actions,['create','mark-issued']);
   const legacy=await page.evaluate(async()=>{
    orders[0].status='待排程';renderTab=()=>{};
    await openPickPreview('order',true);
    return [orders[0].status,window.charges.length,window.actions.join(',')];
   });
   assert.deepEqual(legacy,['待出貨',1,'create,mark-issued,mark-issued']);
   assert.deepEqual(result.charges,[[[{pageId:'p1',delta:-6},{pageId:'p2',delta:-3}],'order']]);
  }
  console.log(width,'PASS 國內/國外 S- 領料後直接待出貨，不重扣');
  await page.close();
 }
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
