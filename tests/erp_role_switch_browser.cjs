// Login navigation in isolated profiles. No live services or employee data.
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const fs=require('node:fs'),assert=require('node:assert/strict');
const origin='https://lematec-erp.pages.dev',token='ntn_qa_switch';
(async()=>{
 const b=await chromium.launch({headless:true,executablePath:process.env.QA_BROWSER_PATH});
 try{
  for(const width of [390,820,1440]){
   const c=await b.newContext({viewport:{width,height:860},hasTouch:width<1000,isMobile:width<1000,serviceWorkers:'block'});
   c.setDefaultTimeout(6000);
   const p=await c.newPage(),errors=[];
   p.on('pageerror',e=>errors.push(e.message));
   await c.route('**/*',r=>{
    const u=new URL(r.request().url());
    if(u.origin!==origin||r.request().method()!=='GET')return r.abort();
    const file=u.pathname==='/'?'index.html':u.pathname.slice(1);
    return fs.existsSync(file)&&fs.statSync(file).isFile()?r.fulfill({path:file}):r.abort();
   });
   const setup=()=>p.evaluate(async()=>{
    syncPermissionPinsFromNotion=async()=>{};
    syncPendingAdminRolePin=()=>{};
    openInstructionSession=async()=>{};
    notionAPI=async(method)=>method==='GET'?{object:'database'}:{};
    for(const role of ['vic','manager'])localStorage.setItem(adminRolePinKey(role),await hashAdminPin('5432'));
    startApp=async()=>{
     document.getElementById('app').style.display='block';
     document.getElementById('loginScreen').style.display='none';
     document.getElementById('roleBadge').textContent=ROLES[ROLE].label;
    };
   });
   const click=sel=>width<1000?p.locator(sel).tap():p.locator(sel).click();
   const exit=async sel=>{
    await Promise.all([p.waitForEvent('load'),click(sel)]);
    await p.locator('#roleSelect').waitFor();
    assert.equal(await p.locator('#tokenInput').inputValue(),'');
    assert.equal(await p.evaluate(()=>localStorage.getItem('lr')),null);
    assert.equal(await p.evaluate(()=>Object.keys(sessionStorage).some(k=>k.startsWith('lematec_admin_pin_verified_')||k==='wi_admin_ticket')),false);
   };
   await p.goto(origin);await setup();
   await p.locator('#tokenInput').fill(token);
   for(const role of ['sales','warehouse','manager','vic','production']){
    await p.selectOption('#roleSelect',role);
    if(['manager','vic'].includes(role)){
     p.once('dialog',d=>d.accept('wrong'));
     await click('#loginBtn');await p.locator('#loginAlert.show').waitFor();
     assert.equal(await p.evaluate(()=>localStorage.getItem('lr')),null);
     p.once('dialog',d=>d.accept('5432'));
    }
    await click('#loginBtn');await p.locator('#switchRoleBtn').waitFor();
    assert.equal(await p.evaluate(()=>localStorage.getItem('lr')),role);
    await p.evaluate(()=>sessionStorage.setItem('wi_admin_ticket','qa'));
    await exit('#switchRoleBtn');
    assert.equal(await p.evaluate(()=>localStorage.getItem('lt')),token);
    assert.equal(await p.locator('#tokenInput').getAttribute('data-saved'),'1');
    assert.equal(await p.locator('#tokenInput').isVisible(),false);
    await click('#changeKey');
    await p.fill('#tokenInput','ntn_discarded');
    await click('#changeKey');
    assert.equal(await p.locator('#tokenInput').inputValue(),'');
    assert.equal(await p.evaluate(()=>localStorage.getItem('lt')),token);
    assert.equal(await p.locator('#roleSelect').inputValue(),'');
    await setup();
   }
   await p.selectOption('#roleSelect','viewer');await click('#loginBtn');
   await exit('#logoutBtn');assert.equal(await p.evaluate(()=>localStorage.getItem('lt')),null);
   assert.deepEqual(errors,[]);console.log(width,'PASS masked switch, 2 protected roles, wrong PIN, logout');
   await c.close();
  }
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
