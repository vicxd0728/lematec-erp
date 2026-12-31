const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(process.env.QA_PUBLISH||'_publish');
const out=process.env.QA_USAGE_OUT;
const day=i=>new Date(Date.now()+28800000-i*86400000).toISOString().slice(0,10);
const row=(feature,visits,minutes,role,device,more={})=>({feature,visits,active_ms:minutes*60000,role,device,task:'',day:day(0),version:616,clicks:visits*3,...more});
const rows=[
 row('orders',29,57,'sales','desktop'),row('orders',6,13,'production','tablet',{day:day(1)}),
 row('orders',0,0,'sales','desktop',{task:'orderSearch',clicks:12}),
 row('orders',0,0,'sales','desktop',{task:'orderCreate',attempts:10,wait_ms:26000,slow:3,successes:8,retries:1,rejected:1,clicks:12,exits:2}),
 row('picking',22,38,'warehouse','phone'),row('supply',13,25,'purchase','desktop'),row('mesApp',11,22,'production','tablet'),
 row('floor',9,20,'production','phone'),row('orders',0,0,'sales','desktop',{task:'orderShip',attempts:6,successes:6,wait_ms:6000}),
 row('floor',0,0,'production','phone',{task:'floorWrite',attempts:12,successes:10,unknown:2,wait_ms:43000,slow:5}),
 row('manager',7,16,'manager','tablet'),row('qc',6,8,'qc','phone'),row('inbound',3,5,'warehouse','phone')
];
(async()=>{
const browser=await chromium.launch({executablePath:process.env.QA_BROWSER_PATH,headless:true});
try{
for(const [name,width,height] of [['desktop',1440,960],['phone',390,844],['tablet',1024,768],['portrait',768,1024]]){
 const p=await browser.newPage({viewport:{width,height},hasTouch:name!=='desktop',serviceWorkers:'block'});
 p.setDefaultTimeout(5000);
 let mode=200,requests=0,batches=[],errors=[],writes=[];
 p.on('pageerror',e=>errors.push(e.message));
 await p.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url()),u=url.pathname;
  if(req.method()==='OPTIONS')return route.fulfill({status:204,headers:{'access-control-allow-origin':'*','access-control-allow-methods':'POST','access-control-allow-headers':'* ,authorization,x-erp-role,x-wi-session,content-type'}});
  if(u==='/api/usage/report'){
    requests++;const range=req.postDataJSON();
    assert.equal(req.headers()['x-wi-session'],'fixture');assert.deepEqual(Object.keys(range).sort(),['from','to']);
    return route.fulfill({headers:{'access-control-allow-origin':'*'},status:mode,json:{rows:rows.filter(r=>r.day>=range.from&&r.day<=range.to)}});
  }
  if(u==='/api/usage/batch'){batches.push(req.postDataJSON());return route.fulfill({headers:{'access-control-allow-origin':'*'},json:{ok:true}});}
  if(req.method()==='POST')writes.push(u);
  const file=path.join(root,u==='/'?'index.html':u);
  if(url.host==='qa.invalid'&&file.startsWith(root+path.sep)&&fs.existsSync(file)&&fs.statSync(file).isFile())return route.fulfill({path:file});
  return route.abort();
 });
 await p.goto('https://qa.invalid/',{waitUntil:'domcontentloaded'});
 await p.evaluate(()=>{
   document.getElementById('bootSplash')?.remove();
   document.getElementById('loginScreen').style.display='none';
   document.getElementById('app').style.display='flex';
   sessionStorage.setItem('usage-notice-v1','1');sessionStorage.setItem('wi_admin_ticket','fixture');
   ROLE='manager';TOKEN='qa-no-network';CURRENT_TAB='analytics';
   document.getElementById('mainContent').innerHTML=renderAnalytics();
   setAnalyticsView('usage');
 });
 assert.equal(await p.locator('#analytics-tab-usage,erp-usage-report').count(),0);
 // The business report may resolve after Vic has started filtering usage.
 await p.evaluate(()=>{
   ROLE='vic';
   loadCoreEssentials=loadCorders=loadStockLog=async()=>{};
   loadAnalyticsFormalMovements=()=>new Promise(done=>window.finishBusiness=done);
   renderTab('analytics');
 });
 await p.locator('#analytics-tab-usage').click();
 const node=sel=>p.locator('erp-usage-report').locator(sel);
 await node('.rank').first().waitFor();
 assert.match(await node('#detail').innerText(),/搜尋訂單/);
 assert.match(await node('.rank').first().innerText(),/1.2 小時/);
 const excess=await node('#out').evaluate(e=>e.scrollWidth-e.clientWidth);
 assert.ok(excess<3,'overflow '+excess);
 if(out)await p.screenshot({path:path.join(out,name+'.png')});
 await p.evaluate(async()=>{
   const el=document.querySelector('erp-usage-report');
   window.finishBusiness([]);
   await new Promise(resolve=>setTimeout(resolve,0));
   renderTab('analytics');
   if(el!==document.querySelector('erp-usage-report'))throw Error('report replaced');
 });
 await node('#more').click();await node('#sort').selectOption('slow');
 assert.match(await node('.rank').first().innerText(),/現場報工/);
 await node('[data-id="orders"]').click();assert.match(await node('#detail').innerText(),/重取回執 1/);
 await node('#role').selectOption('warehouse');assert.equal(await node('.rank').count(),2);
 await node('#device').selectOption('desktop');assert.match(await node('#out').innerText(),/尚無回報/);
 await node('#role').selectOption('');await node('#device').selectOption('');
 await node('[data-days="1"]').click();await node('.rank').first().waitFor();
 assert.match(await node('[data-id="orders"]').innerText(),/57.0 分/);
 mode=503;await node('#refresh').click();await node('#out').filter({hasText:'讀取失敗'}).waitFor();
 mode=403;await node('#refresh').click();await node('#out').filter({hasText:'驗證'}).waitFor();
 await node('#back').click();
 await p.evaluate(()=>{dispatchEvent(new Event('pagehide'));});
 await p.waitForTimeout(180);
 assert.ok(batches.length>0,'batch missing');assert.doesNotMatch(JSON.stringify(batches),/qa-no-network|fixture|sales/);
 assert.equal(requests,4);assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
 console.log('PASS',name,'report, filters, roles, errors, batch, no business writes');
 await p.close();
}
for(const [app,feature,role] of [['workstation','floor','production'],['mes','mesApp','production'],['manager','manager','manager'],['live','live','warehouse'],['ess','ess','ess']]){
 const p=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,serviceWorkers:'block'});
 const dir=app==='ess'?path.join(root,'../_app_ess'):root;
 const seen=[],errors=[],writes=[];
 p.on('pageerror',e=>errors.push(e.message));
 await p.addInitScript(r=>{
  localStorage.setItem('lt','qa-test');localStorage.setItem('lr',r);
  sessionStorage.setItem('lematec_admin_pin_verified_manager','1');
  localStorage.setItem('ess-device-v1','a'.repeat(64));sessionStorage.setItem('usage-notice-v1','1');
 },role);
 await p.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url()),u=url.pathname;
  const respond=json=>route.fulfill({headers:{'access-control-allow-origin':'*','access-control-allow-methods':'POST, GET, OPTIONS','access-control-allow-headers':'authorization,x-erp-role,x-wi-session,content-type'},json});
  if(req.method()==='OPTIONS')return respond({});
  if(u.startsWith('/api/usage/')){seen.push({body:req.postDataJSON(),path:u,role:req.headers()['x-erp-role']});return respond({ok:true});}
  if(u==='/api/workstation/access')return respond({signedIn:true});
  if(u==='/api/ess'&&req.postDataJSON().action==='home')return respond({name:'QA',leaves:[],active:null});
  if(req.method()==='POST')writes.push(u);
  const file=path.join(dir,u.endsWith('/')?u+'index.html':u);
  if(url.host==='qa.invalid'&&file.startsWith(dir+path.sep)&&fs.existsSync(file)&&fs.statSync(file).isFile())return route.fulfill({path:file});
  return route.abort();
 });
 await p.goto('https://qa.invalid/'+(app==='ess'?'':app+'/'),{waitUntil:'load'});
 await p.waitForTimeout(350);
 await p.keyboard.press('Shift');await p.waitForTimeout(130);
 await p.evaluate(()=>dispatchEvent(new Event('pagehide')));await p.waitForTimeout(250);
 assert.deepEqual(errors,[],app+' errors '+JSON.stringify(errors));
 assert.equal(seen.length,1,app+' batch count');
 assert.equal(seen[0].path,app==='ess'?'/api/usage/employee':'/api/usage/batch');
 assert.equal(seen[0].role,app==='ess'?undefined:role);
 assert.equal(seen[0].body.rows[0].feature,feature);
 assert.deepEqual(writes,[]);
 console.log('PASS',app,'isolated mobile feature and batch');
 await p.close();
}
}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
