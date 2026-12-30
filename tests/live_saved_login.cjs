// Isolated test profile and responses. No external requests or real credentials.
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const erp='https://lematec-erp.pages.dev',shell='https://live.lematec-erp.pages.dev';
const suffix='/live/?view=overview&screen=6',fixture='ntn_isolated_live_qa';
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'live-remember-')),build=path.join(tmp,'site');
let ctx,code=200,logins=0,reads=0;
const errors=[];
async function launch(width,height){
  ctx=await chromium.launchPersistentContext(path.join(tmp,'browser'),{
    executablePath:process.env.QA_BROWSER_PATH,headless:true,viewport:{width,height},
    hasTouch:width<1300,isMobile:width<1300,serviceWorkers:'block'
  });
  ctx.setDefaultTimeout(8000);
  await ctx.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(req.url().includes(fixture)){errors.push('credential in URL');return route.abort();}
    if(url.origin==='https://green-wave-c22f.vic-e93.workers.dev'){
      const headers={'access-control-allow-origin':erp,'access-control-allow-headers':'Authorization,X-ERP-Role,Content-Type','access-control-allow-methods':'GET,POST,OPTIONS'};
      if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
      if(req.method()==='POST'&&req.postDataJSON()?.method==='GET'){
        logins++;return route.fulfill({headers,json:{id:'test-materials',object:'database'}});
      }
      if(req.method()==='GET'&&url.pathname==='/api/workstation/live'){
        if(req.headers().authorization!=='Bearer '+fixture||req.headers()['x-erp-role']!=='production')errors.push('session mismatch');
        reads++;
        const now=new Date(),day=new Date(+now+28800000).toISOString().slice(0,10);
        return route.fulfill({status:code,headers,json:{day,readAt:now.toISOString(),orders:[],trend:{days:[],hours:[]}}});
      }
      errors.push('unexpected API '+url.pathname);return route.abort();
    }
    if(![erp,shell].includes(url.origin)||req.method()!=='GET')return route.abort();
    const file=path.join(url.origin===shell?build:process.cwd(),url.pathname.slice(1)+(url.pathname.endsWith('/')?'index.html':''));
    return fs.existsSync(file)&&fs.statSync(file).isFile()?route.fulfill({path:file}):route.abort();
  });
  const page=ctx.pages()[0];
  page.on('pageerror',err=>errors.push(err.name));
  return page;
}
async function connected(page){
  await page.locator('#overview').waitFor();
  assert.equal(await page.locator('#connection').innerText(),'已連線');
  assert.equal(await page.locator('#login').isVisible(),false);
}
(async()=>{
  try{
    require('node:child_process').execFileSync(process.execPath,['scripts/build_floor_app.cjs',build,'live']);
    let p=await launch(1366,768);
    await p.goto(erp+suffix+'&next=bad&role=vic');
    await p.locator('#login').click();
    await p.locator('#tokenInput').waitFor();
    assert.equal(p.url(),erp+'/?station=live&view=overview&screen=6');
    assert.equal(await p.locator('#tokenInput').getAttribute('type'),'password');
    await p.locator('#tokenInput').fill(fixture);
    await p.locator('#roleSelect').selectOption('production');
    await p.locator('#loginBtn').click();
    await connected(p);
    assert.equal(p.url(),erp+suffix);
    assert.equal(logins,1);
    await ctx.close();
    for(const [w,h] of [[390,844],[1180,820],[1920,1080]]){
      p=await launch(w,h);
      await p.goto(shell+suffix);
      await connected(p.frameLocator('iframe'));
      assert.equal(await p.evaluate(()=>localStorage.getItem('lt')),null);
      await p.goto(erp+'/?station=live&view=overview&screen=6');
      await connected(p);
      assert.equal(p.url(),erp+suffix);
      assert.equal(logins,1);
      console.log(w,'PASS restart, standalone and ERP restore');
      if(w!==1920)await ctx.close();
    }
    for(const status of [403,401]){
      code=status;
      await p.goto(shell+suffix);
      const frame=p.frameLocator('iframe');
      await frame.locator('#login').click();
      await frame.locator('#keyStatus').waitFor();
      assert.equal(await frame.locator('#tokenInput').getAttribute('data-saved'),'1');
      assert.equal(await frame.locator('#tokenInput').isVisible(),false);
      assert.equal(await frame.locator('#tokenInput').isDisabled(),true);
      assert.match(await frame.locator('#keyState').innerText(),/已記住/);
      assert.equal(await frame.locator('#tokenInput').inputValue(),'');
      assert.match(await frame.locator('#tokenInput').getAttribute('placeholder'),/已記住/);
      assert.ok(!(await frame.locator('body').innerHTML()).includes(fixture));
      assert.equal(await frame.locator('#roleSelect').inputValue(),'production');
      code=200;
      await frame.locator('#loginBtn').click();
      await connected(frame);
    }
    const old=reads;
    const login=await ctx.newPage();
    await login.goto(erp+'/?station=live&reauth=1');
    await login.evaluate(()=>logout());
    await p.frameLocator('iframe').locator('#login').waitFor();
    assert.equal(await login.locator('#tokenInput').inputValue(),'');
    assert.equal(await login.evaluate(()=>localStorage.getItem('lt')),null);
    await ctx.close();
    p=await launch(390,844);
    await p.goto(shell+suffix);
    await p.frameLocator('iframe').locator('#login').waitFor();
    assert.equal(reads,old);
    assert.deepEqual(errors,[]);
    console.log('PASS masked key, denied access, no login loop, cross-tab logout and fresh restart');
  }finally{
    if(ctx)await ctx.close();
    if(path.dirname(tmp)===os.tmpdir()&&path.basename(tmp).startsWith('live-remember-'))fs.rmSync(tmp,{recursive:true,force:true});
  }
})().catch(err=>{console.error(err);process.exitCode=1});
