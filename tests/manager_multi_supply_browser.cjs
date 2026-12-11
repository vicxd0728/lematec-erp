// Isolated browser acceptance; no production network or business writes.
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const {spawn}=require('node:child_process'),path=require('node:path'),os=require('node:os');
(async()=>{
 const server=spawn(process.execPath,['preview/manager/pilot.mjs'],{cwd:process.cwd(),env:{...process.env,ERP_MANAGER_PILOT_PORT:'0',ERP_MANAGER_PILOT_DB:path.join(os.tmpdir(),'qa-multi-'+Date.now()+'.sqlite')}});
 const url=await new Promise((resolve,reject)=>{server.stdout.on('data',data=>{const m=String(data).match(/http:\/\/127\.0\.0\.1:\d+\/manager\//);if(m)resolve(m[0]);});server.on('exit',reject);});
 const origin=new URL(url).origin,base=await(await fetch(origin+'/api/manager/today',{headers:{'X-ERP-Pilot-Role':'vic'}})).json();
 const orders=base.orders.slice(0,2);if(orders.length!==2)throw Error('synthetic orders absent');
 const browser=await chromium.launch({headless:true,...(process.env.QA_BROWSER_PATH?{executablePath:process.env.QA_BROWSER_PATH}:{})});
 try{for(const width of [1440,390]){
  const page=await browser.newPage({viewport:{width,height:900}});let writes=0;
  let job={id:'00000000-0000-4000-8000-000000000900',material_sku:'QA-PART',status:'加工中',work_number:'QA-JOB',quantity:50,steps:[{type:'加工',supplier:'QA 廠'}],current_step:0,due_date:'2026-12-31',version:1,events:[]};
  let needs=[12,15];
  await page.addInitScript(()=>{localStorage.setItem('lt','test');localStorage.setItem('lr','vic');sessionStorage.setItem('lematec_admin_pin_verified_vic','1');});
  await page.route('**/manager/',async r=>{const response=await r.fetch();await r.fulfill({status:200,contentType:'text/html',body:(await response.text()).replace('data-manager-runtime="local"','data-manager-runtime="erp"')});});
  await page.route('https://green-wave-c22f.vic-e93.workers.dev/**',async r=>{
   const u=new URL(r.request().url());
   if(u.pathname==='/api/supply/jobs')return r.fulfill({json:{ok:true,rows:[job]}});
   if(u.pathname==='/api/supply/write'){
    const req=r.request().postDataJSON();writes++;
    if(!job.events.some(e=>e.detail.order_id===req.order_id)){
     const i=orders.findIndex(o=>o.id===req.order_id);job.events.push({event_id:req.operation_id,action:'link_shortage_order',detail:{order_id:req.order_id,material_sku:'QA-PART',needed:needs[i],missing:needs[i]}});job.related_order||=req.order_id;job.version++;
    }
    return r.fulfill({json:{ok:true,row:job}});
   }
   if(u.pathname==='/api/orders/readiness')return r.fulfill({json:{source:'notion+supabase',readAt:new Date().toISOString(),rows:orders.map((o,i)=>({id:o.id,number:o.number,erpStatus:'待領料',state:'shortage',due:'2026-12-20',lines:[{code:'QA-PART',needed:needs[i],stock:0,missing:needs[i]}]}))}});
   const response=await fetch(origin+u.pathname+u.search,{headers:{'X-ERP-Pilot-Role':'vic'}});const body=await response.json();if(u.pathname.endsWith('/today')){body.source='erp';body.synthetic=false;}return r.fulfill({status:response.status,json:body});
  });
  await page.goto(url);await page.getByText('待領料 2 筆',{exact:false}).waitFor();await page.locator('#formal-readiness summary').click();
  for(let i=0;i<2;i++){const card=page.locator('#formal-readiness-items article').nth(i);await card.getByRole('button',{name:'確認關聯 QA-JOB'}).click();await page.locator('#dialog-body').getByRole('button',{name:'確認關聯',exact:true}).click();await card.getByText('已關聯此訂單 · 非預留庫存').waitFor();}
  const panel=page.locator('#supply-list');await panel.getByText(/目前需求 12、缺 12/).waitFor();await panel.getByText(/目前需求 15、缺 15/).waitFor();
  if(await panel.locator('article').count()!==1||writes!==2||job.events.length!==2)throw Error('job or association duplicated');
  needs=[20,15];await page.locator('#refresh').click();await panel.getByText(/目前需求 20、缺 20/).waitFor();
  if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth))throw Error('horizontal overflow');
  console.log(JSON.stringify({width,orders:2,oneJob:true,currentDemandUpdates:true,writes,stockWrites:0}));await page.close();
 }}finally{await browser.close();server.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
