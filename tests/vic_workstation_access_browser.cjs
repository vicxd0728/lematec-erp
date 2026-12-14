// No production network. Use the real instruction Worker with synthetic data.
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const fixture=require('./instructions.cjs');
async function check(browser,width){
  const f=await fixture();
  const context=await browser.newContext({viewport:{width,height:width===820?1180:870},hasTouch:width<1000,isMobile:width<1000,serviceWorkers:'block'});
  const page=await context.newPage(),errors=[],roles=[],writes=[];
  page.setDefaultTimeout(7000);page.on('pageerror',e=>errors.push(e.message));
  let denied=false;
  const base='https://erp.invalid';
  const today={source:'erp',synthetic:false,orders:[],cases:[],history:[],day:'2026-12-14',dates:['2026-12-14','2026-12-15'],updatedAt:new Date().toISOString()};
  await context.route('**/*',async route=>{
    const r=route.request(),u=new URL(r.url()),file=u.pathname;
    if(u.origin===base){
      if(['/manager/','/manager/app.js','/manager/style.css'].includes(file)){
        const asset=path.resolve('preview/manager',file.split('/').pop()||'index.html');
        return file==='/manager/'?route.fulfill({contentType:'text/html',body:fs.readFileSync(asset,'utf8').replace('data-manager-runtime="local"','data-manager-runtime="erp"')}):route.fulfill({path:asset});
      }
      const name=file==='/'?'index.html':file==='/workstation/'?'erp-workstation-floor.html':file.slice(1);
      if(/^(index\.html|erp-workstation-floor\.html|erp-[a-z-]+\.js)$/.test(name))return route.fulfill({path:path.resolve(name)});
    }
    if(r.method()!=='GET'){writes.push(file);return route.abort();}
    if(file.startsWith('/api/manager/')||file.startsWith('/api/workstation/'))roles.push(r.headers()['x-erp-role']);
    if(file==='/api/manager/today'||file==='/api/manager/tasks')
      return denied?route.fulfill({status:403,json:{error:'無權限'}}):route.fulfill({json:today});
    if(file==='/api/orders/readiness')return route.fulfill({json:{source:'notion+supabase',readAt:today.updatedAt,rows:[]}});
    if(file==='/api/supply/jobs')return route.fulfill({json:{ok:true,rows:[]}});
    if(file==='/api/workstation/orders')return route.fulfill({json:{orders:[],readAt:today.updatedAt}});
    if(file==='/api/instructions'||file==='/api/workstation/access'){
      const res=await f.send(new Request(r.url(),{headers:r.headers()}));
      return route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:await res.text()});
    }
    return route.abort();
  });
  try{
    await page.goto(base+'/');
    await page.evaluate(()=>{
      TOKEN='fixture';ROLE='vic';CURRENT_TAB='schedule';
      localStorage.setItem('lt',TOKEN);localStorage.setItem('lr',ROLE);markAdminRolePinVerified(ROLE);
      document.querySelector('#loginScreen').style.display='none';
      document.querySelector('#app').style.display='block';
      progressCenterView='managerWork';document.querySelector('#mainContent').innerHTML=renderProgressCenter();
    });
    const frame=page.frameLocator('#erp-manager-workspace');
    await frame.getByText(/以 Vic 重新驗證/).waitFor();await frame.locator('#orders-title').waitFor();
    await page.getByText('全頁開啟廠長工作站').click();
    await page.locator('#orders-title').waitFor();await page.getByText(/以 Vic 重新驗證/).waitFor();
    await page.locator('#tasks-view').click();await page.locator('#task-work').waitFor();
    await page.locator('#manager-view').click();await page.locator('#orders-title').waitFor();
    await page.locator('#instruction-inbox').getByText(/以 Vic 重新驗證/).click();
    await page.waitForURL(base+'/?manager=1');assert.equal(await page.locator('#roleSelect').inputValue(),'vic');
    await page.evaluate(ticket=>sessionStorage.setItem('wi_admin_ticket',ticket),await f.ticket('vic'));
    await page.goto(base+'/manager/');
    await page.getByText(/指導書留言 · 0 待回覆/).waitFor();
    await page.goto(base+'/workstation/');await page.locator('#floor-person').getByText('Vic').waitFor();
    await page.goto(base+'/?workstation=1');assert.equal(await page.locator('#roleSelect').inputValue(),'vic');
    denied=true;await page.goto(base+'/manager/');await page.locator('#sign-in').waitFor();
    assert.ok(await page.locator('#main').isHidden());denied=false;
    const count=roles.length;
    const tab=await context.newPage();tab.setDefaultTimeout(7000);
    await tab.goto(base+'/manager/');await tab.getByText('以 Vic 繼續').waitFor();
    await tab.locator('#sign-in-link').click();await tab.waitForURL(base+'/?manager=1');
    assert.equal(await tab.locator('#roleSelect').inputValue(),'vic');await tab.close();
    await page.evaluate(()=>{sessionStorage.clear();localStorage.setItem('lr','sales');});
    await page.goto(base+'/manager/?role=vic');await page.locator('#sign-in').waitFor();
    assert.ok(await page.locator('#main').isHidden());assert.equal(roles.length,count);
    assert.ok(roles.length>=5&&roles.every(r=>r==='vic'));assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
    console.log(width,'PASS Vic embedded, standalone, tasks, WI expired/renewed, floor, new tab, manager denial and non-admin denial');
  }finally{await context.close();f.close();}
}
(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{for(const width of [1366,820,390])await check(browser,width);}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
