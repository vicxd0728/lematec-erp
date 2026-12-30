const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH);
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
(async()=>{
const b=await chromium.launch({executablePath:process.env.QA_BROWSER_PATH});
try{
const dir=path.resolve(process.argv[2]),fixture=await b.newPage();
await fixture.goto(require('node:url').pathToFileURL(path.join(dir,'供應鏈追蹤試用.html')).href);
const data=await fixture.evaluate(()=>({seed,orders,mats,boms,catalog}));
for(const w of [390,820,1440]){
 const p=await b.newPage({viewport:{width:w,height:900},serviceWorkers:'block',isMobile:w<1400,hasTouch:w<1400});
 p.setDefaultTimeout(3500);const errors=[],writes=[];
 p.on('pageerror',e=>errors.push(e.message));
 await p.route('**/*',r=>{
  const url=new URL(r.request().url());
  if(r.request().method()!=='GET')writes.push(url.pathname);
  if(url.origin==='https://qa.invalid'&&/^\/(index\.html|erp-[\w-]+\.(css|js))$/.test(url.pathname)&&fs.existsSync('.'+url.pathname))return r.fulfill({path:'.'+url.pathname});
  if(url.pathname==='/api/supply/attention')return r.fulfill({json:{readAt:Date.now(),rows:[{job:'QA-101',subject:'QA 訂單',message:'入庫逾期'}]}});
  if(url.pathname==='/api/supply/order-options'&&r.request().method()==='GET')return r.fulfill({json:{ok:true,rows:[{id:data.orders[0].id,number:'QA-101',erpStatus:'待領料',group:'shortage',basis:'BOM 子件',review:false,missing:25,needed:100}]}});
  return r.abort();
 });
 await p.goto('https://qa.invalid/index.html');
 await p.evaluate(d=>{
  ROLE='purchase';CURRENT_TAB='schedule';progressCenterView='supply';supplyJobs=d.seed;supplyLoaded=true;supplyApplyCatalog(d.catalog);
  orders.splice(0,orders.length,...d.orders);mats.splice(0,mats.length,...d.mats);boms.splice(0,boms.length,...d.boms);
  document.querySelector('#loginScreen').style.display='none';document.querySelector('#app').style.display='flex';renderTab('schedule');
 },data);
 const check=async()=>assert.deepEqual(await p.evaluate(()=>[...document.querySelectorAll('#mainContent,.sc-job,.sc-tools,.modal-bg.open .modal')].filter(e=>e.scrollWidth-e.clientWidth>2).map(e=>[e.className,e.clientWidth,e.scrollWidth])),[]);
 await check();assert.equal(await p.locator('.sc-job').count(),6);
 await p.locator('#bootSplash').waitFor({state:'hidden',timeout:7000});
 await p.screenshot({path:path.join(dir,'erp-'+w+'.png')});
 await p.locator('[data-focus=overdue]').click();assert.equal(await p.locator('.sc-job').count(),1);
 await p.locator('.sc-actions .btn-blue').click();await p.fill('#scReply','測試');await check();await p.locator('#modalInner .form-actions .btn-ghost').click();
 await p.locator('.sc-head .btn-blue').click();await check();await p.locator('#supplyTitle').fill('qa-202');
 await p.locator('#scOptions input').first().check();assert.equal(await p.evaluate(()=>scPicked().length),1);await check();await p.locator('#modalInner .form-actions .btn-ghost').click();
 await p.evaluate(()=>{TOKEN='synthetic';startSupplyWatch();});
 await p.locator('#supplyNotice summary').click();
 await p.getByText('QA 訂單 · 入庫逾期',{exact:true}).waitFor();
 await check();
 const result=await p.evaluate(()=>{
   stopSupplyWatch();
   const batch=(id,n,days)=>({job_id:id,quantity:n,unit:'件',status:'加工中',fulfillment:{state:'open',label:'加工中'},stock_at:new Date(Date.now()+days*86400000).toISOString()});
   const a=batch('1',10,1),b=batch('2',15,3),item={code:'QA',needed:30,stock:5,missing:25,outside:[a,a,b]};
   const show=()=>renderPendingOrderShortage({shortages:[item]});
   const full=show();b.fulfillment={state:'stocked',label:'已入庫',quantity:15};
   return [full.includes('預計最快齊料 '+scTime(b.stock_at)),show().includes('齊料日待確認'),show().includes('已入庫')];
 });
 assert.deepEqual(result,[true,true,true]);
 assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);console.log('isolated full index',w,'PASS');await p.close();
}
}finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
