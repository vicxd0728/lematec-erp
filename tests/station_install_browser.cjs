const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core'),fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path');
const origin='https://lematec-erp.pages.dev',entries={workstation:'erp-workstation-floor.html',manager:'preview/manager/index.html',mes:'mes/index.html',live:'live/index.html'};
(async()=>{
 const b=await chromium.launch({executablePath:process.env.QA_BROWSER_PATH,headless:true});
 try{
 const ctx=await b.newContext({isMobile:true,hasTouch:true,serviceWorkers:'block',viewport:{width:390,height:844}});
 const live=process.env.CHECK_PWA_LIVE==='1';
 const builds=fs.mkdtempSync(path.join(require('os').tmpdir(),'erp-installs-'));
 if(!live)for(const k of Object.keys(entries))require('node:child_process').execFileSync(process.execPath,['scripts/build_floor_app.cjs',path.join(builds,k),k]);
 await ctx.route('**/*',r=>{
   const req=r.request(),u=new URL(req.url()),key=u.pathname.split('/')[1],url=u.pathname;
   if(u.hostname==='green-wave-c22f.vic-e93.workers.dev'){
     const headers={'access-control-allow-origin':origin,'access-control-allow-headers':'*,Authorization,X-ERP-Role,Content-Type','access-control-allow-methods':'GET,POST,OPTIONS'};
     if(req.method()==='OPTIONS')return r.fulfill({status:204,headers});
     if(req.method()==='POST'&&req.postDataJSON()?.method==='GET')return r.fulfill({headers,json:{id:'qa',object:'database'}});
     return r.fulfill({status:503,headers,json:{error:'isolated'}});
   }
   if(/^https:\/\/(floor|mes|live|manager)\.lematec-erp\.pages\.dev$/.test(u.origin)&&req.method()==='GET'){
     if(live)return r.continue();
     const alias=u.hostname.split('.')[0];
     const file=path.join(builds,alias==='floor'?'workstation':alias,url.slice(1)+(url.endsWith('/')?'index.html':''));
     return fs.existsSync(file)?r.fulfill({path:file}):r.abort();
   }
   if(u.origin!==origin||req.method()!=='GET')return r.abort();
   if(live)return r.continue();
   if(url==='/')return r.fulfill({path:'index.html'});
   if(url==='/erp/')return r.fulfill({contentType:'text/html',body:require('../scripts/build_erp_launcher.cjs')(fs.readFileSync('index.html','utf8'))});
   if(url==='/manager/')return r.fulfill({contentType:'text/html',body:fs.readFileSync(entries.manager,'utf8').replace('data-manager-runtime="local"','data-manager-runtime="erp"')});
   const file=(url==='/'+key+'/'&&entries[key])||url.slice(1).replace(/^manager\//,'preview/manager/');
   return file&&fs.existsSync(file)&&fs.statSync(file).isFile()?r.fulfill({path:file}):r.abort();
 });
 const p=await ctx.newPage();p.setDefaultTimeout(18000);
 await p.goto(origin+'/erp/');
 assert.ok(await p.locator('#loginScreen').count());
 assert.equal(await p.locator('link[rel=manifest]').evaluate(l=>l.href),origin+'/manifest.webmanifest');
 assert.equal(await p.evaluate(()=>typeof goHome),'function');
 for(const key of Object.keys(entries)){
  const url='https://'+(key==='workstation'?'floor':key)+'.lematec-erp.pages.dev/'+key+'/';
  await p.goto(origin+'/'+key+'/?order=QA-NO-LEAK&role=qa');
  const btn=p.locator('#install-station'),panel=p.locator('#station-install-guide');
  await btn.waitFor({state:'visible'});
   if(p.url().startsWith(origin+'/')){
     assert.equal(await btn.innerText(),'獨立安裝');
     const opened=ctx.waitForEvent('page');
     await btn.click();
     const independent=await opened;
     await independent.waitForLoadState('domcontentloaded').catch(()=>{});
     assert.equal(independent.url(),'https://'+(key==='workstation'?'floor':key)+'.lematec-erp.pages.dev/'+key+'/');
     await independent.close();
     console.log(key,'PASS separate install origin');
   }
  await p.goto(url+'?order=QA-NO-LEAK&role=qa');
  await btn.waitFor({state:'visible'});assert.equal(p.url(),url);
  assert.equal(await p.locator('iframe').getAttribute('src'),origin+'/'+key+'/');
  assert.equal(await p.locator('link[rel=manifest]').evaluate(l=>l.href),url+'manifest.webmanifest');
  assert.equal(await btn.evaluate(e=>getComputedStyle(e,'::before').content.includes('↓')),true,key+' missing install button stylesheet');
  for(const [width,height] of [[320,700],[390,844],[820,1180],[1180,820],[1366,768]]){
   await p.setViewportSize({width,height});
   await btn.click({trial:true});
   const rect=await btn.boundingBox();
   assert(rect.width>=40&&rect.height>=39&&rect.x>=0&&rect.x+rect.width<=width+1,key+' '+width+JSON.stringify(rect));
   await btn.click();await panel.waitFor({state:'visible'});
   assert.equal(await panel.locator('input').inputValue(),url);
   assert(await panel.evaluate(d=>d.scrollWidth<=d.clientWidth+1),key+' guide overflow');
   if(process.env.QA_SHOTS&&width===390)await p.screenshot({path:path.join(process.env.QA_SHOTS,key+'-install.png')});
   await panel.locator('[data-close]').click();
   if(process.env.QA_SHOTS&&width===390)await p.screenshot({path:path.join(process.env.QA_SHOTS,key+'-bar.png')});
  }
  if(!live){
   for(const result of ['dismissed','accepted','error']){
    const prompts=await p.evaluate(async outcome=>{
      let count=0;
      const event=Object.assign(new Event('beforeinstallprompt',{cancelable:true}),{prompt:async()=>{count++;if(outcome==='error')throw Error('QA');},userChoice:Promise.resolve({outcome})});
      window.dispatchEvent(event);
      const el=document.querySelector('#install-station');el.click();el.click();
      await new Promise(resolve=>setTimeout(resolve,0));return count;
    },result);
    assert.equal(prompts,1);
    if(result==='accepted'){assert.equal(await btn.textContent(),'安裝中');continue;}
    await panel.waitFor({state:'visible'});
    assert(!(await panel.locator('.si-info').innerText()).includes('已完成安裝'));
    await panel.locator('[data-close]').click();
   }
   await p.evaluate(()=>window.dispatchEvent(new Event('appinstalled')));
   assert.equal(await btn.innerText(),'已安裝');
  }
  console.log(key,'PASS install guide, app URL, 5 viewports',live?'production read only':'simulated prompt results');
  if(key!=='workstation'){
    const ids={manager:'sign-in-link',live:'login',mes:'mes-login'};
    const extra={manager:'view=tasks&case=QA-007',mes:'order=12345678-abcd-4321-8102-abcdef012345&view=plan',live:process.env.QA_OVERVIEW?'view=overview&screen=6':'view=line3&screen=2&rotate=1'}[key];
    const fr=p.frameLocator('iframe');
    await p.goto(url+'?'+extra+'&next=bad&role=vic');
    await fr.locator('#'+ids[key]).click();
    await fr.locator('#tokenInput').fill('ntn_synthetic');
    await fr.locator('#roleSelect').selectOption('production');
    await fr.locator('#loginBtn').click();
    await fr.locator('link[rel="manifest"][href="/'+key+'/manifest.webmanifest"]').waitFor({state:'attached'});
    const inner=p.frames().find(f=>f.url().startsWith(origin+'/'+key+'/'));
    assert.equal(inner?.url(),origin+'/'+key+'/?'+extra);
    assert.equal(p.url(),url+'?'+extra);
    assert.equal(await p.evaluate(()=>localStorage.getItem('lt')),null);
    assert.equal(await inner.evaluate(()=>localStorage.getItem('lr')),'production');
    await inner.evaluate(()=>localStorage.clear());
    console.log(key,'PASS login return to exact view without leaking session');
  }
 }
 }finally{await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
