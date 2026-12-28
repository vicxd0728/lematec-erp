// Local fixture only. No ERP, Notion or Supabase requests are forwarded.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const origin='https://lematec-erp.pages.dev',output=process.env.ERP_QA_OUTPUT;
const baseline=process.env.ERP_QA_BASELINE==='1';
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.QA_BROWSER_PATH});
 try{for(const width of [1440,390,820,1180]){
  const c=await browser.newContext({viewport:{width,height:width===820?1080:width===1180?820:900},isMobile:width<1000,hasTouch:width<1000,serviceWorkers:'block'});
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
  await p.evaluate(()=>{
   document.querySelector('#bootSplash')?.remove(); TOKEN='qa';ROLE='qc';window._coreLoaded=true;
   document.querySelector('#loginScreen').style.display='none';document.querySelector('#app').style.display='block';
   window._inboundsLoaded=true;window._inboundDataSource='supabase';
   orders=[];mats=[]; inbounds=[{id:'legacy',no:'IB-OLD',qcStatus:'品檢通過',date:todayStr()}];
   _qcInspectionsLoaded=true;_qcInspectionsScope='all';QC_SUB='report';QC_DATE='30';
   window._qcInspections=Array.from({length:14},(_,i)=>({
    id:'qa-'+i,no:'QC-'+(100+i),matName:'組裝接頭',matCode:'Y-QA-'+i,orderRef:'IB-'+(100+i),
    inspector:i===2?'甲':'乙',qtyAct:2.75,qtyReq:2.75,qtyBad:i===13?0:0.0085,
    badReason:i===2?'尺寸偏差':i===3?'原因 "A" <測試>':'外觀刮傷',
    handling:'核對原單',result:i===13?'待檢驗':i===12?'條件通過':i===11?'通過':'不通過',date:todayStr()
   }));
   loadTabData=async()=>{};switchTab('qc');
  });
  const scope=k=>p.locator('[data-qc-report-scope="'+k+'"]');
  const rows=p.locator('.qc-history-grid [data-qc-id]');
  const back=()=>p.locator('#qcScopeBar').getByText('返回報表').click();
  const fits=async()=>{assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1&&
    [...document.querySelectorAll('#mainContent .qc-history-grid,#mainContent #qcScopeBar,#mainContent .qc-reason')].every(e=>e.getBoundingClientRect().right<=innerWidth+1)),true)};
  await scope('fail').waitFor();await fits();await snap('report');
  await scope('fail').click();assert.equal(await rows.count(),11);
  await fits();await back();await scope('pass').click();assert.equal(await rows.count(),2);
  await back();await scope('month').click();assert.equal(await rows.count(),14);
  await back();await scope('review').click();assert.equal(await rows.count(),13);
  await back();await scope('reason').filter({hasText:'尺寸偏差'}).click();
  assert.equal(await rows.count(),1);assert.equal(await rows.first().getAttribute('data-qc-id'),'qa-2');
  await p.locator('#qcHistorySearch').fill('甲 Ｙ－ＱＡ－２');await p.locator('#qcHistorySearch').press('Enter');
  assert.equal(await rows.count(),1);await fits();
  await rows.first().scrollIntoViewIfNeeded();await snap('history');
  await rows.first().click();assert.match(await p.locator('#modalInner').innerText(),/QC-102/);
  assert.match(await p.locator('#modalInner').innerText(),/0\.0085/);
  await p.locator('#modalInner').getByText('關閉明細').click();await back();
  await scope('reason').filter({hasText:'原因 "A"'}).click();assert.equal(await rows.count(),1);
  assert.equal(await rows.first().getAttribute('data-qc-id'),'qa-3');
  await p.locator('#qcScopeBar').getByText('清除報表條件').click();assert.equal(await rows.count(),14);
  assert.equal(await p.locator('[data-inbound-id="legacy"]').count(),1);
  for(const kind of ['inbound','orders']){
   await p.evaluate(k=>{Object.assign(qcPendingSearchState(k),{q:'previous',draft:'previous'});selectQCSub('report');},kind);
   await scope(kind).click();assert.equal(await p.locator('#qcPendingSearch-'+kind).inputValue(),'');
   assert.equal(await p.evaluate(()=>QC_SUB),kind==='inbound'?'pending':'order_qc');
  }
  assert.deepEqual(errors,[]);console.log('PASS',width,'fail=11 pass=2 month=14 review=13 exact=1 pending=2 no write requests');
  await c.close();
 }}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
