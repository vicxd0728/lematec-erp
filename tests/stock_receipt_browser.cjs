// No requests leave this browser context. Tests the actual modal and stock ticket.
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.QA_BROWSER_PATH});
 try{
 for(const width of [390,820,1180,1440]){
  const page=await browser.newPage({viewport:{width,height:width===820?1180:820},hasTouch:width<1400,serviceWorkers:'block'});
  const writes=[],errors=[];
  page.setDefaultTimeout(4500);
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async r=>{
   const u=new URL(r.request().url()),file=u.pathname==='/'?'index.html':u.pathname.slice(1);
   if(r.request().method()!=='GET'){writes.push(u.pathname);return r.abort()}
   if(u.hostname==='lematec-erp.pages.dev'&&fs.existsSync(file)&&fs.statSync(file).isFile())return r.fulfill({path:file});
   return r.abort();
  });
  await page.goto('https://lematec-erp.pages.dev/');
  await page.evaluate(()=>{
   document.querySelector('#bootSplash')?.remove();TOKEN='fixture';ROLE='warehouse';window._coreLoaded=true;
   document.querySelector('#loginScreen').style.display='none';document.querySelector('#app').style.display='flex';
   window.qa={requests:[],logs:[],messages:[]};
   window.matId=crypto.randomUUID();
   mats=[mapSupabaseInventoryMaterial({notion_page_id:matId,sku:'QA-01',stock:4048,balance_version:'2026-12-24T00:00:00.123456Z'})];
   showToast=m=>qa.messages.push(m);refreshAffectedData=async()=>{};
   notionAPI=async(method,url,body)=>{qa.logs.push(body.properties);return {id:'qa-log'}};
   postInventoryAdjustTask=async p=>{
    qa.requests.push(p);
    return {transaction_id:'qa',stock_log_id:1,before_stock:4048,after_stock:4168,delta:120,ref_no:'ADJ-'+p.operation_id};
   };
   openEditStock(matId);
  });
  assert.equal(await page.locator('#stockOperator').count(),0);
  assert.match(await page.locator('#stockAccount').innerText(),/倉管.*warehouse/);
  await page.fill('#newStock','4168');
  await page.click('#stockSetConfirm');
  assert.equal(await page.evaluate(()=>qa.requests.length),0);
  assert.match(await page.evaluate(()=>qa.messages.at(-1)),/原因/);
  await page.fill('#editStockReason','QA 盤點');
  assert.ok(await page.locator('#modalInner').evaluate(p=>p.scrollWidth<=p.clientWidth+1));
  if(process.env.ERP_QA_OUTPUT){
   fs.mkdirSync(process.env.ERP_QA_OUTPUT,{recursive:true});
   await page.locator('#modalInner').screenshot({path:path.join(process.env.ERP_QA_OUTPUT,'stock-'+width+'.png')});
  }
  await page.click('#stockSetConfirm');
  await page.waitForFunction(()=>qa.messages.some(m=>m.includes('正式庫存已更新')));
  const q=await page.evaluate(()=>qa);
  assert.equal(q.requests.length,1);assert.equal(q.logs.length,1);
  const p=q.requests[0],log=q.logs[0];
  assert.equal(p.expected_stock,4048);assert.equal(p.stock,4168);assert.equal(p.operator_name,undefined);
  assert.equal(log['修改人員'].rich_text[0].text.content,'warehouse');
  assert.match(log['備註'].rich_text[0].text.content,/操作帳號 warehouse/);
  assert.equal(log['料件編號'].rich_text[0].text.content,'QA-01');
  assert.ok(log['備註'].rich_text[0].text.content.includes('ADJ-'+p.operation_id));
  assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);
  console.log('PASS',width);await page.close();
 }
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
