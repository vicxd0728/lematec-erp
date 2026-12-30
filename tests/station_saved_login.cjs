// Offline. Reuse one Chrome profile across full restarts, then try a clean one.
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const fs=require('node:fs'),assert=require('node:assert/strict'),os=require('node:os'),path=require('node:path');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'erp-key-reopen-'));
const erp='https://lematec-erp.pages.dev',key='ntn_QA_reopen_only';
const routes={
  manager:['preview/manager/index.html','sign-in-link'],
  mes:['mes/index.html','mes-login'],
  workstation:['erp-workstation-floor.html','floor-login-link'],
  live:['live/index.html','login']
};
const shell=k=>'https://'+(k==='workstation'?'floor':k)+'.lematec-erp.pages.dev';
let ctx;
async function open(profile,width=390){
  ctx=await chromium.launchPersistentContext(path.join(root,profile),{
    executablePath:process.env.QA_BROWSER_PATH,headless:true,serviceWorkers:'block',
    viewport:{width,height:844},hasTouch:true,isMobile:true
  });
  ctx.setDefaultTimeout(8000);
  await ctx.route('**/*',r=>{
    const u=new URL(r.request().url()),s=u.pathname,k=s.split('/')[1];
    assert.ok(!u.href.includes(key));
    // LIVE directly tries read-only access. Exercise the denied re-login branch too.
    if(u.hostname==='green-wave-c22f.vic-e93.workers.dev'&&s.startsWith('/api/workstation/')){
      const headers={'access-control-allow-origin':erp,'access-control-allow-headers':'Authorization,X-ERP-Role,Content-Type','access-control-allow-methods':'GET,OPTIONS'};
      if(r.request().method()==='OPTIONS')return r.fulfill({status:204,headers});
      assert.equal(r.request().headers().authorization,'Bearer '+key);
      return r.fulfill({status:403,headers,json:{error:'QA denied'}});
    }
    if(r.request().method()!=='GET')return r.abort();
    if(u.origin===erp&&s==='/manager/')return r.fulfill({contentType:'text/html',body:fs.readFileSync(routes.manager[0],'utf8').replace('data-manager-runtime="local"','data-manager-runtime="erp"')});
    const file=u.origin===erp?(s==='/'?'index.html':s==='/'+k+'/'&&routes[k]?routes[k][0]:s.slice(1).replace(/^manager\//,'preview/manager/')):
      u.origin===shell(k)&&routes[k]?path.join(root,k,s.slice(1)+(s.endsWith('/')?'index.html':'')):null;
    return file&&fs.existsSync(file)&&fs.statSync(file).isFile()?r.fulfill({path:file}):r.abort();
  });
  return ctx.pages()[0];
}
(async()=>{
  try{
    for(const k in routes)require('node:child_process').execFileSync(process.execPath,['scripts/build_floor_app.cjs',path.join(root,k),k]);
    let p=await open('saved');
    await p.goto(erp+'/?manager=1');
    await p.evaluate(t=>{
      localStorage.setItem('lt',t);localStorage.setItem('lr','vic');
      sessionStorage.setItem('lematec_admin_pin_verified_vic','1');
    },key);
    await ctx.close();
    for(const k in routes){
      p=await open('saved',k==='manager'?820:390);
      await p.goto(shell(k)+'/'+k+'/');
      const f=p.frameLocator('iframe');
      await f.locator('#'+routes[k][1]).click();
      await f.locator('#keyStatus').waitFor();
      assert.equal(await f.locator('#roleSelect').inputValue(),'vic');
      assert.equal(await f.locator('#tokenInput').isVisible(),false);
      assert.equal(await f.locator('#tokenInput').inputValue(),'');
      assert.equal(await p.evaluate(()=>localStorage.getItem('lt')),null);
      assert.equal(await f.locator('body').evaluate(()=>sessionStorage.getItem('lematec_admin_pin_verified_vic')),null);
      assert.ok(!(await f.locator('body').innerHTML()).includes(key));
      if(k==='manager'){
        await f.locator('body').evaluate(async()=>{
          syncPermissionPinsFromNotion=async()=>{};
          syncPendingAdminRolePin=()=>{};
          openInstructionSession=async()=>{};
          notionAPI=async()=>({object:'database'});
          localStorage.setItem(adminRolePinKey('vic'),await hashAdminPin('5432'));
        });
        p.once('dialog',d=>d.accept('wrong'));
        await f.locator('#loginBtn').click();
        await f.locator('#loginAlert.show').waitFor();
        assert.match(await f.locator('#loginAlert').innerText(),/密碼錯誤/);
        assert.equal(await f.locator('#tokenInput').isVisible(),false);
        p.once('dialog',d=>d.accept('5432'));
        await f.locator('#loginBtn').click();
        await f.locator('link[rel="manifest"][href="/manager/manifest.webmanifest"]').waitFor({state:'attached'});
      }
      console.log(k,'PASS cold restart, protected role, no API key re-entry or relay');
      await ctx.close();
    }
    p=await open('fresh');
    await p.goto(shell('manager')+'/manager/');
    const fresh=p.frameLocator('iframe');
    await fresh.locator('#sign-in-link').click();
    await fresh.locator('#tokenInput').waitFor();
    assert.equal(await fresh.locator('#keyStatus').isVisible(),false);
    assert.match(await fresh.locator('#rememberHint').textContent(),/找不到/);
    console.log('PASS separate profile needs its own login');
  }finally{
    await ctx?.close();
    if(path.dirname(root)===os.tmpdir()&&path.basename(root).startsWith('erp-key-reopen-'))fs.rmSync(root,{recursive:true,force:true});
  }
})().catch(e=>{console.error(e);process.exitCode=1});
