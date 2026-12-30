const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.QA_BROWSER_PATH,headless:true});
 try{
 for(const [width,height] of [[1440,960],[390,844],[1024,768],[768,1024]]){
 const p=await browser.newPage({viewport:{width,height},hasTouch:width<1300,serviceWorkers:'block'});
 const errors=[],writes=[];
 p.setDefaultTimeout(3000);
 await p.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url());
  if(req.method()==='POST'&&!url.pathname.startsWith('/api/usage/'))writes.push(url.pathname);
  const file=path.resolve('.'+(url.pathname==='/'?'/index.html':url.pathname));
  if(url.host==='qa.invalid'&&file.startsWith(process.cwd()+path.sep)&&fs.existsSync(file)&&fs.statSync(file).isFile())return route.fulfill({path:file});
  return route.abort();
 });
 await p.goto('https://qa.invalid/',{waitUntil:'domcontentloaded'});
 await p.evaluate(()=>{
  document.getElementById('bootSplash')?.remove();
  document.getElementById('loginScreen').style.display='none';
  document.getElementById('app').style.display='flex';
  sessionStorage.setItem('usage-notice-v1','1');
  ROLE='warehouse';TOKEN='qa';CURRENT_TAB='orders';
  mats=[{id:'a',code:'QA-ONE',name:'QA品項',type:'成品',stock:10}];
  picks=[{id:'p',no:'QA-PICK',orderId:'b',date:'2026-12-31'}];inbounds=[{id:'i',no:'QA-IN',date:'2026-12-31'}];customers=[];orders=[{id:'b',no:'QA-123',productId:'a',qty:2,status:'待領料',customer:'公司',date:'2026-12-31'}];
  document.getElementById('mainContent').innerHTML=renderOrders();
 });
 const input=p.locator('#ordSearchQ'),hint=p.locator('#orderQueryHint');
 await input.evaluate(el=>{
  el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
  el.value='品項';
  el.dispatchEvent(new Event('input',{bubbles:true}));
  el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,isComposing:true}));
  if(getOrderFilters().q||document.querySelector('#orderQueryHint').textContent.includes('搜尋中'))throw Error('IME submitted early');
  el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));
 });
 await input.fill('qa-one');
 assert.match(await hint.textContent(),/Enter/);
 await input.evaluate(el=>{el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));if(!document.querySelector('#orderQueryHint').textContent.includes('搜尋中'))throw Error('missing busy')});
 await p.waitForFunction(()=>document.querySelector('#orderQueryHint')?.textContent.includes('1 筆'));
 await input.fill('qa-missing');await input.press('Enter');
 await p.waitForFunction(()=>document.querySelector('#orderQueryHint')?.textContent.includes('0 筆'));
 for(const id of ['inv_q','pickingSearch','inboundSearch','fullBomAuditSearch']){
  await p.evaluate(id=>{
   const target=document.getElementById('mainContent');
   if(id==='fullBomAuditSearch'){
    window._fullBomAudit={...buildFullBomAuditReport(Array.from({length:80},(_,i)=>({id:String(i),sku:'QA-'+i,code:'QA-'+i,name:'QA'+i,type:'成品'})),[]),versions:{},q:'',status:'all',type:'all',sort:'sku',page:1};
    renderFullBomAuditDialog();
    openModal();
   }else{
    CURRENT_TAB={inv_q:'inventory',pickingSearch:'picking',inboundSearch:'inbound'}[id];
    target.innerHTML=({inv_q:renderInventory,pickingSearch:renderPicking,inboundSearch:renderInbound})[id]();
   }
  },id);
  await p.evaluate(id=>{const el=document.getElementById(id); if(!el?.isConnected)throw Error('missing '+id);
   el.scrollIntoView({block:'center'});el.value='QA';if(id==='fullBomAuditSearch'){el.value='Q';el.dispatchEvent(new Event('input',{bubbles:true}));el.value='QA';}
   const before=el.getBoundingClientRect();
   el.dispatchEvent(new Event('input',{bubbles:true}));
   const pending=document.getElementById(el.id+'Pending'),rect=pending?.getBoundingClientRect();
   if(!pending?.textContent.includes('搜尋中')||!rect.width||rect.left<0||rect.right>innerWidth+1||el.getBoundingClientRect().top!==before.top)throw Error(el.id+' hint '+JSON.stringify(rect));
  },id);
  await p.waitForFunction(id=>!document.getElementById(id+'Pending'),id).catch(e=>{throw Error(id+' '+errors+' '+e)});
 }
 await p.evaluate(async()=>{
  CURRENT_TAB='corders';ROLE='sales';DATA_LOAD_MODE.corders='recent';window.corders=[{no:'QA-1'}];
  document.getElementById('mainContent').innerHTML=limitedDataHint('corders','蝦皮');
  dbQueryAll=async()=>{throw Error('synthetic offline')};
  ensureXlsxLoaded=async()=>{};
  await loadFullData('corders',true);
  if(!document.getElementById('history-search-corders')?.textContent.includes('重試')||window.corders[0]?.no!=='QA-1')throw Error('history failure');
 });
 assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
 console.log('PASS',width,height,'orders draft/busy/1/0, inventory, picking, inbound, BOM, history failure, no business posts');
 await p.close();
 }
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
