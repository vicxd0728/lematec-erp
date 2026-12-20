const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const scenario=require('./employee_service.cjs');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const origin='https://lematec-erp.pages.dev',site='https://ess.lematec-erp.pages.dev';
(async()=>{
 const b=await chromium.launch({headless:true,executablePath:process.env.QA_BROWSER_PATH});
 try{for(const width of [390,820,1440]){
  const c=await b.newContext({viewport:{width,height:880},hasTouch:width<1000,isMobile:width<1000,serviceWorkers:'block'});
  const f=await scenario(),errors=[];
  c.setDefaultTimeout(6500);
  c.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
  try{
   await c.route('**/*',async r=>{
    const q=r.request(),u=new URL(q.url());
    if(u.origin==='https://green-wave-c22f.vic-e93.workers.dev'&&u.pathname.startsWith('/api/ess')){
      const req=new Request(q.url(),{method:q.method(),headers:q.headers(),body:q.postData()||undefined});
      const res=await f.handle(req);
      return r.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:await res.text()});
    }
    if(![site,origin].includes(u.origin)||q.method()!=='GET')return r.abort();
    const file=(u.origin===site?'ess/':'')+(u.pathname==='/'?'index.html':u.pathname.slice(1));
    if(!fs.existsSync(file)||!fs.statSync(file).isFile())return r.abort();
    return r.fulfill({path:file});
   });
   const p=await c.newPage();await p.goto(origin);
   const click=l=>width<1000?l.tap():l.click();
   await p.evaluate(()=>{
     TOKEN='ntn_fixture';ROLE='vic';window._leaveStatsLoaded=true;sessionStorage.setItem('wi_admin_ticket','qa-proof');
     document.querySelector('#loginScreen').style.display='none';
     document.querySelector('#app').style.display='block';
     renderLeavePage(document.querySelector('#mainContent'));
   });
   await click(p.getByRole('button',{name:'▦ QR Code'}));
   const d=p.locator('dialog[open]');
   assert.equal(await d.locator('a').getAttribute('href'),site+'/');
   if(process.env.QA_SHOTS)await d.locator('img').screenshot({path:path.join(process.env.QA_SHOTS,'qr-'+width+'.png')});
   await click(d.getByText('關閉'));await click(p.getByText('裝置與啟用碼'));
   await click(d.getByText('產生個人啟用碼'));
   await d.getByText(/僅顯示一次/).waitFor();
   const code=(await d.locator('#ess-msg').innerText()).split('\n')[1];
   await click(d.getByText('關閉'));
   await p.evaluate(()=>{ROLE='production';renderLeavePage(document.querySelector('#mainContent'));});
   assert.equal(await p.getByText('裝置與啟用碼').count(),0);
   const [a]=await Promise.all([c.waitForEvent('page'),click(p.getByRole('link',{name:'員工服務 ↗'}))]);
   await a.locator('#code').fill(code);
   assert.equal(a.url(),site+'/');assert.equal(await a.evaluate(()=>localStorage.getItem('lt')),null);
   await click(a.locator('#activate button'));await a.locator('#home').waitFor();
   if(process.env.QA_SHOTS)await a.screenshot({path:path.join(process.env.QA_SHOTS,'ess-'+width+'.png')});
   assert(await a.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
   await click(a.locator('#out'));await a.fill('#destination','出貨');await click(a.locator('#trip button'));
   await a.getByText('確認回廠').waitFor();
   await a.reload();await a.getByText('確認回廠').waitFor();
   a.once('dialog',dlg=>dlg.accept());await click(a.locator('#out'));await a.getByText('已記錄回廠。').waitFor();
   await click(a.locator('#leave'));await a.selectOption('#mode','time');
   await a.fill('#from','11:30');await a.fill('#to','13:30');
   await click(a.locator('#request button'));await a.getByText('待審核').waitFor();
   assert.equal(f.docs.length,1);assert.equal(f.docs[0].properties.請假時數.number,1);
   assert.deepEqual(errors,[]);console.log(width,'PASS ERP QR, admin issue, production entry, isolated ESS, return and leave');
  }finally{await c.close();f.close();}
 }}finally{await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1})
