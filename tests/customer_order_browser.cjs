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
 await p.evaluate(()=>{
  document.getElementById('bootSplash')?.remove();
  document.getElementById('loginScreen').style.display='none';
  document.getElementById('app').style.display='flex';
  ROLE='vic';TOKEN='fixture';CURRENT_TAB='orders';
  window.created=[];showToast=s=>window.notice=s;
  logUserAction=()=>{};refreshAffectedData=async()=>{};
  mats=[{id:'sku1',code:'QA-ONE',name:'QA品項',type:'成品',stock:10}];
  customers=[{id:crypto.randomUUID(),type:'overseas',code:'2602QA001',name:'QA'},
    {id:'domtrade-qa',type:'domestic',name:'測試客戶',code:'K0001',source:'domesticTrade'}];
  notionAPI=async(method,endpoint,body,scope)=>{
   if(endpoint!=='pages'||method!=='POST'||body.parent.database_id!==DB.orders)throw Error('unexpected write');
   created.push({props:body.properties,scope});return {id:crypto.randomUUID()};
  };
  openModal('newOrder',{tab:'overseas'});
 });
 const field=k=>p.locator('#'+k);
 await field('m_code').fill('2602QA001');await p.locator('#custSuggest > div').first().click();
 assert.equal(await field('m_order_date').inputValue(),'2026-12-31');
 await field('m_code').fill('QQQ');assert.equal(await field('m_cust').inputValue(),'');
 await field('m_code').fill('2602QA001');await p.locator('#custSuggest > div').first().click();
 await field('m_order_date').fill('2026-01-01');await field('tabDomestic').click();
 assert.equal(await field('m_order_date').inputValue(),'2026-12-31');
 await field('orderSubmitBtn').click();
 assert.match(await p.evaluate(()=>window.notice),/選擇客戶/);
 await field('m_dom_cust').selectOption('domtrade-qa');
 await field('m_order_no').fill('QA-001');await field('m_date').fill('2027-01-03');
 assert.ok((await field('m_product_search').boundingBox()).width>155);
 await p.evaluate(()=>selectProduct('sku1'));
 await field('m_qty').fill('2');await field('orderSubmitBtn').click();
 assert.match(await p.evaluate(()=>window.notice),/待核/);
 await field('m_dom_pending').check();
 await field('m_order_date').fill('');await field('orderSubmitBtn').click();
 assert.match(await p.evaluate(()=>window.notice),/下單日期/);
 assert.equal(await p.evaluate(()=>created.length),0);
 await field('m_order_date').fill('2026-12-30');
 assert.ok(await field('modalInner').evaluate(b=>b.scrollWidth<=b.clientWidth+2));
 if(process.env.QA_SHOTS)await p.screenshot({path:path.join(process.env.QA_SHOTS,width+'-pending.png')});
 await field('orderSubmitBtn').click();
 const result=await p.evaluate(()=>({created,notice:window.notice}));
 assert.equal(result.created.length,1,result.notice);assert.equal(result.created[0].scope,'domestic_customer_pending');
 assert.equal(result.created[0].props['下單日期'].date.start,'2026-12-30');
 assert.equal(result.created[0].props['客戶主檔ID'],undefined);
 await p.evaluate(()=>openModal('newOrder',{tab:'overseas'}));
 assert.equal(await field('m_order_date').inputValue(),'2026-12-31');
 await field('m_code').fill('2602QA001');await p.locator('#custSuggest > div').first().click();
 await field('m_order_no').fill('QA-002');await field('m_date').fill('2027-01-08');
 await p.evaluate(()=>selectProduct('sku1'));await field('m_qty').fill('10');
 await field('m_order_date').scrollIntoViewIfNeeded();
 if(process.env.QA_SHOTS)await p.screenshot({path:path.join(process.env.QA_SHOTS,width+'-default-day.png')});
 await p.clock.setFixedTime(new Date('2026-12-31T16:01:00Z'));
 await field('orderSubmitBtn').click();
 const saved=await p.evaluate(()=>created[1]?.props);
 assert.equal(saved['下單日期'].date.start,'2027-01-01');
 assert.equal(saved['交期'].date.start,'2027-01-08');
 assert.deepEqual(errors,[]);
 await p.close();console.log(width,height,'PASS');
 }}finally{await br.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
