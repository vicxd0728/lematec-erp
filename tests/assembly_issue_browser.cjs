const assert=require('node:assert/strict'),fs=require('node:fs');
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const out=process.env.QA_SHOTS||fs.mkdtempSync('qa-');
fs.mkdirSync(out,{recursive:true});
(async()=>{
 const br=await chromium.launch({headless:true,executablePath:process.env.QA_BROWSER_PATH});
 try{for(const [width,height] of [[390,844],[820,1180],[1180,820],[1440,980]]){
 const x=await require('./assembly_issue_flow.cjs')();
 const {oid,source,so1,so2,f}=x;
 const p=await br.newPage({viewport:{width,height},hasTouch:width!==1440,isMobile:width!==1440,serviceWorkers:'block'});
 try{
 p.setDefaultTimeout(5500);
 const errors=[];
 p.on('pageerror',e=>errors.push(e.message));p.on('dialog',d=>d.accept());
 let lost=true;
 await p.route('**/*',async r=>{
   const req=r.request(),u=new URL(req.url()),s=u.pathname;
   if(req.url()==='https://erp.invalid/')return r.fulfill({path:'index.html',contentType:'text/html'});
   if(/^\/[a-z0-9-]+\.(?:js|mjs|css)$/.test(s)&&fs.existsSync(s.slice(1)))return r.fulfill({path:s.slice(1)});
   if(['/api/workstation/allocations','/api/orders/stock-action','/api/orders/stock-audit','/api/workstation/events'].includes(s)){
    const headers={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,OPTIONS'};
    if(req.method()==='OPTIONS')return r.fulfill({headers,status:204});
    const res=await f.send(new Request(req.url(),{method:req.method(),headers:{Authorization:'Bearer fixture','X-ERP-Role':'vic','Content-Type':'application/json'},body:req.postData()}));
    if(s.endsWith('/stock-action')&&res.ok&&lost){lost=false;return r.abort();}
    if(!res.ok)console.log(s,res.status,await res.clone().text());
    return r.fulfill({status:res.status,json:await res.json(),headers});
   }
   return r.abort();
 });
 await p.goto('https://erp.invalid/');
 await p.evaluate(({oid,so1,so2,pid})=>{
  ROLE='vic'; TOKEN='fixture';
  document.getElementById('loginScreen')?.remove();
  showToast=(s)=>window.notice=s;
  refreshAffectedData=loadPicks=async()=>{};renderTab=()=>{};
  orders=[oid,so1,so2].map((id,n)=>({id,no:n?'QA-SO-'+n:'SFG-TEST',qty:n?60:100,orderType:n?'國內':'半成品',matCode:'QA-FLT',productId:pid,status:'待領料'}));
  mats=[{id:pid,code:'QA-FLT',name:'QA-FLT',type:'成品'}];
  openModal('newOrder',{tab:'sfg',shortageSource:{orderId:so1,orderNo:'QA-SO-1',materialId:pid,code:'QA-FLT',suggestedQty:60}});
 },{oid,so1,so2,pid:source.productId});
 const check=async(name)=>{
  assert.ok(await p.evaluate(()=>{const b=document.querySelector('#modalInner');return b.scrollWidth<=b.clientWidth+2&&b.clientWidth>0;}));
  await p.screenshot({path:out+'/'+width+'-'+name+'.png'});
 };
 assert.equal(await p.locator('[data-sale]').first().inputValue(),'60');
 assert.ok((await p.inputValue('#m_note')).includes(so1));
 await p.fill('#m_sfg_qty','100');await p.fill('[data-sale="'+so1+'"]','40');await p.fill('[data-sale="'+so2+'"]','50');
 assert.match(await p.textContent('#sfgAllocation [role=status]'),/預計備庫 10 件/);
 await check('split');
 await p.evaluate(async oid=>{closeModal();await viewAssemblyAllocation(oid);},oid);
 await p.fill('[data-sale="'+so1+'"]','40');await p.fill('[data-sale="'+so2+'"]','50');
 await p.getByText('儲存分配',{exact:true}).click();await p.waitForSelector('[data-origin]');
 assert.equal(await p.locator('[data-origin]').count(),2);
 await p.evaluate(async oid=>{closeModal();await openComponentIssue(oid);},oid);
 await p.click('#fillKits');assert.equal(await p.locator('[data-part]').first().inputValue(),'60');
 await p.click('#fillAll');assert.match(await p.textContent('#componentIssue [role=status]'),/60 \/ 100/);
 await check('partial');await p.click('#componentIssue .btn-green');
 await p.waitForFunction(()=>document.querySelector('#componentIssue').innerText.includes('關閉後'));
 await p.evaluate(async oid=>{closeModal();await openComponentIssue(oid);},oid);await p.getByText('續接原領料',{exact:true}).click();
 await p.waitForFunction(()=>orders[0].status==='待排程');
 await x.start();await x.restock();
 await p.evaluate(async oid=>{orders[0].status='生產中';await openComponentIssue(oid);},oid);
 assert.match(await p.textContent('#componentIssue [role=status]'),/已領齊/);await check('supplement');
 await p.click('#componentIssue .btn-green');await p.waitForFunction(()=>window.notice.includes('已領齊'));
 assert.equal((await x.q('select * from inventory_transactions')).length,3);
 assert.equal(source.erpStatus,'生產中');
 assert.deepEqual(errors,[]);
 console.log(width,'PASS split, shortage, retry, start, supplement');
 }catch(e){console.log(await p.evaluate(()=>[window.notice,document.querySelector('#modalInner')?.innerText.slice(-160)]));throw e;}
 finally{await p.close();await x.close();}
 }}finally{await br.close();}
})().catch(e=>{console.error(e.stack);process.exitCode=1});
