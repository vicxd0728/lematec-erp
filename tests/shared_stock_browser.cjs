const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
(async()=>{
 const br=await chromium.launch({headless:true,executablePath:process.env.QA_BROWSER_PATH});
 try{for(const [width,height] of [[390,844],[820,1180],[1180,820],[1440,980]]){
 const p=await br.newPage({viewport:{width,height},hasTouch:width!==1440,isMobile:width!==1440,serviceWorkers:'block'});
 await p.clock.setFixedTime(new Date('2026-12-30T16:05:00Z'));
 const errors=[];p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(4000);
 await p.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url());
  const file=path.resolve('.'+(url.pathname==='/'?'/index.html':url.pathname));
  if(req.method()==='GET'&&url.host==='qa.invalid'&&file.startsWith(process.cwd()+path.sep)&&fs.existsSync(file)&&fs.statSync(file).isFile())return route.fulfill({path:file});
  return route.abort();
 });
 await p.goto('https://qa.invalid/');

 const {buildOrderReadiness}=await import('../erp-order-readiness.mjs');
 const fixture=['QA-A','QA-B','QA-C'].map((number,i)=>({id:require('crypto').randomUUID(),number,kind:'domestic',productId:i===2?'bb':'aa',planned:500,erpStatus:'待領料'}));
 const rows=buildOrderReadiness(fixture,{materials:['aa','bb'].map(id=>({id,notion_page_id:id,sku:'QA-'+id})),balances:[{material_id:'aa',quantity:500},{material_id:'bb',quantity:800}],headers:[],components:[],picks:[],pickItems:[]});
 await p.evaluate(({rows,fixture})=>{
  document.getElementById('bootSplash')?.remove();
  document.getElementById('loginScreen').style.display='none';
  document.getElementById('app').style.display='flex';
  ROLE='vic';TOKEN='fixture';CURRENT_TAB='orders';window._ORD_SUB='list';
  orders=fixture.map(o=>({...o,no:o.number,status:o.erpStatus,orderType:'國內',qty:o.planned,created:'2026-12-31'}));
  orderReadinessSnapshot={rows:new Map(rows.map(o=>[canonicalPageId(o.id),o])),at:Date.now()};
  Object.assign(getOrderFilters(),{type:'all',status:'all',date:'0',q:''});
  renderTab('orders');
 },{fixture,rows});
 const btn=p.getByRole('button',{name:/共用不足 2 筆/});await btn.click();
 const main=p.locator('#mainContent');assert.match(await main.innerText(),/目前 2 筆明細/);
 assert.equal(await main.getByText(/合計缺 500/).count(),2);
 assert.doesNotMatch(await main.innerText(),/QA-C/);
 assert.equal(await p.evaluate(()=>getOrderFilters().status),'shared');
 await p.evaluate(()=>updateOrderFilter('status','all'));
 assert.match(await main.innerText(),/QA-C/);
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
 await p.evaluate(()=>{CURRENT_TAB='schedule';progressCenterView='orders';progressOrderType='all';renderTab('schedule')});
 await p.locator('#mainContent button').filter({hasText:'共用不足'}).first().click();
 assert.equal(await p.evaluate(()=>progressCenterFilter),'shared');
 assert.equal(await main.locator('[aria-label="篩選訂單進度"]').inputValue(),'shared');
 assert.equal(await p.evaluate(()=>progressCompareStatus()),'shared');
 await main.locator('[aria-label="篩選訂單進度"]').selectOption('all');
 assert.equal(await p.evaluate(()=>progressCenterFilter),'all');
 await main.locator('[aria-label="篩選訂單進度"]').selectOption('shared');
 assert.equal(await main.getByText(/合計缺 500/).count(),2);
 if(process.env.QA_SHOTS){fs.mkdirSync(process.env.QA_SHOTS,{recursive:true});await p.screenshot({path:process.env.QA_SHOTS+'/'+width+'-shared-progress.png',fullPage:true,animations:'disabled'});}
 await p.evaluate(()=>progressResetFilters());
 assert.equal(await p.evaluate(()=>progressCenterFilter),'all');
 assert.deepEqual(errors,[]);console.log(width,height,'PASS shared stock, clear, layout');
 await p.close();
 }}finally{await br.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
