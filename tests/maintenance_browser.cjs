// Local ERP files and synthetic receipts only.
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
(async()=>{
 const b=await chromium.launch({headless:true,executablePath:process.env.QA_BROWSER_PATH});
 try{
 for(const [width,height] of [[390,844],[820,1180],[1180,820],[1440,900]]){
  const page=await b.newPage({viewport:{width,height},hasTouch:width<1200,isMobile:width<1000,serviceWorkers:'block'});
  page.setDefaultTimeout(5000);
  const errors=[],writes=[];
  page.on('pageerror',e=>errors.push(e.message));
  const now=Date.now(),data={ok:true,checked:now,jobs:['video','mirror'].map(job=>({job,start:now-1e8,next:now+36e5,alarmCheck:{at:now-60000},history:[
   {slot:now-3600000,state:job==='video'?'success':'failed',ended:now-3500000,counts:job==='video'?{videos:3,verified:3}:{checked:30,details:1,linked:1,created:2,review:1},reason:'UNCERTAIN_WRITE'},
   {slot:now-25200000,state:'missing'}]}))};
  await page.route('**/*',r=>{
   const req=r.request(),u=new URL(req.url()),file=u.pathname==='/'?'index.html':u.pathname.slice(1);
   if(req.method()==='OPTIONS')return r.fulfill({headers:{'Access-Control-Allow-Headers':'Authorization, X-ERP-Role','Access-Control-Allow-Origin':'*'}});
   if(req.method()!=='GET'){writes.push(u.pathname);return r.abort()}
   if(u.pathname==='/api/health/maintenance')return r.fulfill({headers:{'access-control-allow-origin':'*'},json:data});
   if(u.hostname==='lematec-erp.pages.dev'&&fs.existsSync(file)&&fs.statSync(file).isFile())return r.fulfill({path:file});
   return r.abort();
  });
  await page.goto('https://lematec-erp.pages.dev/');
  await page.evaluate(()=>{
   document.querySelector('#bootSplash')?.remove();TOKEN='fixture';ROLE='vic';window._coreLoaded=true;
   document.querySelector('#loginScreen').style.display='none';document.querySelector('#app').style.display='flex';
   loadTabData=async()=>{};runHealthCheck=async()=>{};startCronNotice();
  });
  await page.locator('#cronNotice button').click();
  const panel=page.locator('#cronPanel');
  await panel.waitFor();assert.match(await panel.innerText(),/已核對 3 部/);
  await panel.locator('summary').last().click();assert.match(await panel.innerText(),/無回執/);
  await panel.locator('button').click();await page.waitForTimeout(250);
  assert.ok(await panel.locator('details[open]').count()===1);
  assert.ok(await panel.evaluate(p=>p.scrollWidth<=p.clientWidth+1));
  if(process.env.ERP_QA_OUTPUT){
   fs.mkdirSync(process.env.ERP_QA_OUTPUT,{recursive:true});
   await panel.screenshot({path:path.join(process.env.ERP_QA_OUTPUT,'maintenance-'+width+'.png')});
  }
  await page.evaluate(()=>{stopCronNotice();ROLE='warehouse';startCronNotice()});
  assert.equal(await page.locator('#cronNotice button').count(),0);
  assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);console.log('PASS',width,'alerts, history, read-only');await page.close();
 }
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
