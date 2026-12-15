// Run against the reviewed CRM build and the isolated ERP Worker. No live routes.
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),setup=require('./crm_orders.cjs');
const read=file=>fs.readFileSync(path.join(process.env.CRM_BUILD,file),'utf8');
const clip=(s,a,b)=>{const i=s.indexOf(a),j=s.indexOf(b,i+1);assert.ok(i>=0&&j>i);return s.slice(i,j)};
const app=read('app.js'),worker=read('_worker.js');
const handlers=clip(worker,'function isErpCustomerOrder1005(','function boundedErpOrders(')+clip(worker,'async function updateErpOrderStatus(env','async function writeErpNote(env');
const editor=clip(app,'function crmShipmentEditor1085(','function renderErpOrders()');
const save=clip(app,'  const statusSave = event.target.closest','  const orderNote = event.target.closest');
const shots=process.env.QA_SHOTS;
(async()=>{
 const br=await chromium.launch({headless:true,executablePath:process.env.QA_BROWSER_PATH});
 try{
 for(const [width,height] of [[1440,940],[390,844],[820,1180],[1180,820]]){
   let close;
   const f=await setup({after:fn=>close=fn});
   const context=await br.newContext({viewport:{width,height},hasTouch:width!==1440,isMobile:width!==1440,serviceWorkers:'block'});
   try{
     const env={ERP_BEARER_TOKEN:'fixture'};
     const api=vm.runInNewContext(handlers+';({fetchErpOrders,updateErpOrderStatus})',{ERP_WORKER_URL2:'https://erp.invalid',now4:()=>'',reliableFetch:(url,opt)=>f.f.send(new Request(url,opt))});
     await f.create();
     const row=f.pages[0];row.properties['狀態'].select.name='待出貨';
     const page=await context.newPage();
     await context.route('**/*',async route=>{
       const r=route.request(),u=new URL(r.url());
       if(u.hostname!=='crm.invalid')return route.abort();
       if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/styles.css"><main style="margin:20px"></main><p id="msg"></p>'});
       if(u.pathname==='/styles.css')return route.fulfill({contentType:'text/css',body:read('styles.css')});
       if(u.pathname==='/api/workflow'){
         const payload=r.method()==='POST'?await api.updateErpOrderStatus(env,r.postDataJSON()):await api.fetchErpOrders(env);
         return route.fulfill({json:payload});
       }
       return route.abort();
     });
     await page.goto('https://crm.invalid/');
     await page.addScriptTag({content:`
       const runtime={erpOrderStatus:{state:'ready'}},customers=[],currentUserName=()=>'Vic',escapeHtml=s=>s,render=()=>{};
       const showToast=s=>document.getElementById('msg').textContent=s;
       window.crmUpdateTrackedFetch=window.fetch.bind(window);
       async function syncErpOrders(){
         runtime.erpOrders=(await (await fetch('/api/workflow')).json()).orders;
         document.querySelector('main').innerHTML=crmShipmentEditor1085(runtime.erpOrders[0],'ready');
       }
       ${editor}
       document.addEventListener('click',event=>{${save}});
       syncErpOrders();
     `});
     page.on('dialog',d=>d.accept());
     const date=page.locator('[data-crm-ship-day]'),button=page.locator('[data-erp-order-status-save]');
     await button.click();await page.getByText(/請先選擇實際出貨日/).waitFor();
     assert.equal(f.patches(),0);
     await date.fill('2026-01-02');
     assert.ok(await button.evaluate(el=>el.getBoundingClientRect().height>=44&&el.getBoundingClientRect().right<=innerWidth));
     await page.screenshot({path:path.join(shots,width+'-shipment.png')});
     if(width===1440)await button.click();else await button.tap();
     await page.getByText(/狀態已同步並完成回讀驗證/).waitFor();
     assert.equal(row.properties['狀態'].select.name,'已完成');assert.equal(f.patches(),1);
     assert.equal(await button.count(),0);
     console.log(width,'CRM editor -> ERP -> CRM PASS');
   }finally{await context.close();close()}
 }
 }finally{await br.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
